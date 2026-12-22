import { dirname, join } from "node:path";
import { entriesOf, EVIDENCE_TYPES, type EvidenceType, readLedger } from "../../src/core/evidence.ts";
import { STATE_VERSION } from "../../src/core/state-version.ts";
import { isRecord } from "../../src/core/tool-input.ts";
import { latestSessionId } from "../hooks/session-state.ts";
import { ledgerPath, readTaskList } from "../hooks/status-file.ts";
import { ensureStateDir, readOrNull, runCheckout, withLock, writeFileAtomic } from "../io.ts";
import type { Tool } from "../omca.ts";
import { treeFields, unstampedNote, workingTreeStamp } from "../tree-stamp.ts";
import { argReader, isoTimestamp, rootOf, stringArg, WORKING_DIRECTORY } from "./args.ts";

export const SNIPPET_MAX_CHARS = 2000;
export const COMMAND_MAX_CHARS = 2000;
export const VERIFIED_BY_MAX_CHARS = 200;
export const TASK_ID_MAX_CHARS = 200;
const DEFAULT_READ_ENTRIES = 20;
// A full read is many 2,000-character snippets; 100,000 holds about 50, well under the client's 500,000 ceiling.
const EVIDENCE_MAX_RESULT_CHARS = 100_000;
// The mod reads the ledger through $.fs.read, which fails past 4 MiB.
const ROTATE_BYTES = 1024 * 1024;
const ROTATE_ENTRIES = 1000;
export const KEEP_ENTRIES = 500;

type Ledger = { document: Record<string, unknown>; entries: unknown[] };

export type EvidenceEntry = {
  type: EvidenceType;
  command: string;
  exit_code: number;
  output_snippet: string;
  timestamp: string;
  verified_by?: string;
  task_id?: string;
  tree?: string;
  tree_unfinished?: true;
  worktree?: string;
  record_id?: string;
  [key: string]: unknown;
};

// The ledger is an append-only audit trail, so a file that does not parse is refused rather than replaced.
function parseLedger(path: string, text: string): Ledger {
  const read = readLedger(text);
  if (read.kind === "refused") {
    const what = read.code === "version" ? `${path}: ${read.reason}` : `${path} is not an evidence ledger ({"entries": [...]})`;
    throw new Error(`${what}; move it aside to keep logging evidence`);
  }
  return { document: read.document, entries: entriesOf(read.document) ?? [] };
}

function readLedgerFile(path: string): Ledger {
  const text = readOrNull(path);
  return text === null ? { document: {}, entries: [] } : parseLedger(path, text);
}

const capped = (value: string, max: number): string => (value.length > max ? Array.from(value).slice(0, max).join("") : value);

const writeLedger = (path: string, { document, entries }: Ledger): void =>
  writeFileAtomic(path, `${JSON.stringify({ version: STATE_VERSION, ...document, entries }, null, 2)}\n`);

export type Appended = { total: number; isAppended: boolean };

/**
 * Appends the entry under the ledger's lock, moving old entries to the month's archive first when
 * the live ledger is over its cap. An entry whose `record_id` is already logged is not appended.
 */
export async function appendEvidence(
  root: string,
  entry: EvidenceEntry,
  beforeWrite?: () => Promise<void>,
  lockTimeoutMs?: number,
  now = new Date(),
): Promise<Appended> {
  const path = ledgerPath(root);
  return withLock(
    `${path}.lock`,
    async () => {
      if (beforeWrite !== undefined) await beforeWrite();
      const text = readOrNull(path);
      let ledger = text === null ? { document: {}, entries: [] } : parseLedger(path, text);
      if (entry.record_id !== undefined && ledger.entries.some((existing) => isRecord(existing) && existing.record_id === entry.record_id)) {
        return { total: ledger.entries.length, isAppended: false };
      }
      if (text !== null && isOverCap(text, ledger)) {
        try {
          ledger = archiveOverflow(path, ledger, now).kept;
        } catch (error) {
          console.error("omca: the evidence ledger was not rotated; the entry is still logged", error);
        }
      }
      ledger.entries.push(entry);
      writeLedger(path, ledger);
      return { total: ledger.entries.length, isAppended: true };
    },
    lockTimeoutMs,
  );
}

/** The run and list of the final task a verdict names, so a verdict for one list's task #N never closes another list's, and the checkout it covers. */
function verdictStamp(root: string, taskId: string): { fields: { run: string; task_list: string; worktree?: string }; checkout: string } {
  if (taskId === "") throw new Error("evidence_log: a final_verification names the run's final task in task_id");
  const list = readTaskList(root, latestSessionId() ?? process.env.CLAUDE_CODE_SESSION_ID ?? "");
  const task = list.tasks.find(({ id }) => id === taskId);
  if (task?.isFinal !== true) throw new Error(`evidence_log: task #${taskId} is not a final task on this session's task list; name the run's final task in task_id`);
  const checkout = runCheckout(root, task.worktree);
  if (checkout === undefined) throw new Error(`evidence_log: task #${taskId} names the worktree ${task.worktree} in metadata.worktree, and git does not list it for this repository; correct it with TaskUpdate, or set it to null when the work is in this checkout`);
  return { fields: { run: task.run, task_list: list.id, ...(checkout !== root && { worktree: checkout }) }, checkout };
}

async function evidenceLog(args: Record<string, unknown>): Promise<string> {
  const arg = argReader(args, "evidence_log").string;
  const type = arg("evidence_type");
  if (!(EVIDENCE_TYPES as readonly string[]).includes(type)) {
    throw new Error(`evidence_log: evidence_type must be one of ${EVIDENCE_TYPES.join(", ")}`);
  }
  const command = arg("command");
  const exitCode = args.exit_code;
  if (typeof exitCode !== "number" || !Number.isInteger(exitCode)) throw new Error("evidence_log: exit_code must be an integer");
  const snippet = arg("output_snippet");
  const verifiedBy = arg("verified_by", "");
  const taskId = capped(arg("task_id", ""), TASK_ID_MAX_CHARS);
  const root = rootOf(arg("working_directory", ""));
  const { fields, checkout } = type === "final_verification" ? verdictStamp(root, taskId) : { fields: {}, checkout: root };
  const tree = await workingTreeStamp(checkout);

  const entry = {
    type: type as EvidenceType,
    command: capped(command, COMMAND_MAX_CHARS),
    exit_code: exitCode,
    output_snippet: capped(snippet, SNIPPET_MAX_CHARS),
    timestamp: isoTimestamp(),
    ...(verifiedBy && { verified_by: capped(verifiedBy, VERIFIED_BY_MAX_CHARS) }),
    ...(taskId && { task_id: taskId }),
    ...fields,
    ...treeFields(tree),
  };
  ensureStateDir(root);
  const { total } = await appendEvidence(root, entry);
  return `Evidence recorded: ${type} (exit ${exitCode}), ${total} total entries${unstampedNote(tree)}`;
}

function evidenceRead(args: Record<string, unknown>): string {
  const { entries } = readLedgerFile(ledgerPath(rootOf(stringArg(args, "working_directory", "", "evidence_read"))));
  if (entries.length === 0) return "No verification evidence recorded.";
  const limit = argReader(args, "evidence_read").integer("limit", DEFAULT_READ_ENTRIES);
  if (limit <= 0 || entries.length <= limit) return JSON.stringify({ entries }, null, 2);
  return `[showing ${limit} of ${entries.length} entries: pass limit=0 for all]\n${JSON.stringify({ entries: entries.slice(-limit) }, null, 2)}`;
}

const archiveMonth = (now: Date): string => `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, "0")}`;

const isOverCap = (text: string, ledger: Ledger): boolean => Buffer.byteLength(text) > ROTATE_BYTES || ledger.entries.length > ROTATE_ENTRIES;

/** Writes all but the newest entries to the month's archive and returns the ledger that keeps the rest; the caller writes it. */
function archiveOverflow(path: string, ledger: Ledger, now: Date): { kept: Ledger; moved: number } {
  const moved = ledger.entries.slice(0, -KEEP_ENTRIES);
  if (moved.length === 0) return { kept: ledger, moved: 0 };
  const archivePath = join(dirname(path), `verification-evidence.${archiveMonth(now)}.json`);
  const archive = readLedgerFile(archivePath);
  // Archive first: a crash between the two writes duplicates entries instead of losing them.
  writeLedger(archivePath, { ...archive, entries: [...archive.entries, ...moved] });
  return { kept: { ...ledger, entries: ledger.entries.slice(-KEEP_ENTRIES) }, moved: moved.length };
}

/** Moves all but the newest entries to the month's archive once the live ledger passes either cap. Returns how many moved. */
export async function rotateLedger(root: string, now = new Date()): Promise<number> {
  const path = ledgerPath(root);
  return withLock(`${path}.lock`, () => {
    const text = readOrNull(path);
    if (text === null) return 0;
    const ledger = parseLedger(path, text);
    if (!isOverCap(text, ledger)) return 0;
    const { kept, moved } = archiveOverflow(path, ledger, now);
    if (moved > 0) writeLedger(path, kept);
    return moved;
  });
}

export const tools: Tool[] = [
  {
    name: "evidence_log",
    description:
      "Record a run's final verdict, or a check OMCA did not log, in the project's evidence log with its real exit code. OMCA logs a plain check it recognizes when it finishes: one test, build or lint command whose exit code the shell call reports as its own. Log everything else here: a check in a pipe, a `;` list, a script or a command substitution, a runner OMCA does not recognize, a manual check, and a run sent to the background once it ends. Before completing a run's final task, log one final_verification entry with that task's task_id.",
    inputSchema: {
      type: "object",
      properties: {
        evidence_type: {
          type: "string",
          enum: [...EVIDENCE_TYPES],
          description:
            "final_verification is a run's verdict. A run's final task cannot complete until one with exit_code 0 names its task_id.",
        },
        command: { type: "string", description: "Command that was executed" },
        exit_code: {
          type: "integer",
          description: "The command's exit code. For final_verification, 0 records COMPLETE.",
        },
        output_snippet: { type: "string", description: "Relevant output snippet (truncated if needed)" },
        verified_by: { type: "string", default: "", description: "Agent or user who verified" },
        working_directory: WORKING_DIRECTORY,
        task_id: {
          type: "string",
          default: "",
          description: "The id of the run's final task this verdict covers. Set it on final_verification entries only.",
        },
      },
      required: ["evidence_type", "command", "exit_code", "output_snippet"],
    },
    annotations: {
      title: "Log verification evidence",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    _meta: {
      "anthropic/searchHint": "record a final verdict, or a check OMCA did not log itself",
      "anthropic/alwaysLoad": true,
    },
    call: evidenceLog,
  },
  {
    name: "evidence_read",
    description:
      "Return the newest entries of the project's verification evidence log as JSON, oldest first, or a no-evidence message. It returns 20 entries by default and pass limit=0 for all; when entries are cut the output starts with a line giving the count shown and the total. The log is never cleared and is shared by all sessions in the project, so it holds entries from earlier sessions and other runs; there is no filter, and each output_snippet is capped at 2,000 characters. Use it to confirm what was logged, for example evidence a subagent reports.",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          default: DEFAULT_READ_ENTRIES,
          description: "Newest entries to return, oldest first. Default 20. Set to 0 for every entry.",
        },
        working_directory: WORKING_DIRECTORY,
      },
    },
    annotations: { title: "Read verification evidence", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    _meta: {
      "anthropic/searchHint": "review all logged verification evidence before claiming a task complete",
      "anthropic/maxResultSizeChars": EVIDENCE_MAX_RESULT_CHARS,
    },
    call: evidenceRead,
  },
];
