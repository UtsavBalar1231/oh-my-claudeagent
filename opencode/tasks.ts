import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { namesTask, passingVerdict, readLedger } from "../src/core/evidence.ts";
import { isHookDisabled } from "../src/core/kill-switch.ts";
import { isOpen, type NativeTask, openBlockers, parseTask } from "../src/core/native-tasks.ts";
import { LEDGER } from "../src/core/omca-paths.ts";
import { isRecord } from "../src/core/tool-input.ts";
import { INVALID_LEDGER_REASON } from "../src/core/verification.ts";
import { compareTree, UNCHECKED_TREE } from "../servers/tree-stamp.ts";
import { removeFile, withLock, writeFileAtomic } from "../servers/io.ts";
import { contained, readLocal, readTaskFiles, TASK_FILE_BYTE_LIMIT, TASK_LIMIT, TASKS_DIR } from "./state.ts";

export const TASK_STATUSES = ["pending", "in_progress", "completed", "deleted"] as const;
export type TaskStatusChange = typeof TASK_STATUSES[number];

export type NewTask = { subject: string; description: string; activeForm: string; metadata: Record<string, unknown> };
export type TaskChange = {
  taskId: string;
  status?: TaskStatusChange;
  subject?: string;
  description?: string;
  activeForm?: string;
  owner?: string;
  addBlocks?: readonly string[];
  addBlockedBy?: readonly string[];
  metadata?: Record<string, unknown>;
};

const HIGH_WATER = ".highwatermark";

export const tasksLock = (root: string): string => join(root, ".omca", "state", "tasks.lock");
const taskFile = (root: string, id: string): string => join(root, TASKS_DIR, `${id}.json`);

type StoredTask = Record<string, unknown> & { id: string };

function prepare(record: StoredTask): { text: string; task: NativeTask } {
  const text = `${JSON.stringify(record, null, 2)}\n`;
  if (Buffer.byteLength(text) > TASK_FILE_BYTE_LIMIT) throw new Error(`Task #${record.id} exceeds the ${TASK_FILE_BYTE_LIMIT}-byte limit; put long detail in a plan document and name it`);
  const task = parseTask(text);
  if (task === undefined) throw new Error(`Task #${record.id} would no longer read as a task on the list (metadata._internal hides a task), so nothing was written`);
  return { text, task };
}

const writeText = (root: string, id: string, text: string): void => writeFileAtomic(contained(taskFile(root, id), root), text);

const holdsFinal = (): boolean => !isHookDisabled(process.env.OMCA_DISABLED_HOOKS, "final-verification");

function readStored(root: string, id: string): StoredTask {
  const bytes = readLocal(root, taskFile(root, id), TASK_FILE_BYTE_LIMIT);
  const parsed: unknown = bytes === null ? null : JSON.parse(bytes.toString("utf8"));
  if (!isRecord(parsed)) throw new Error(`Task #${id} cannot be read`);
  return { ...parsed, id };
}

const idList = (value: unknown): string[] => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []);
const withId = (value: unknown, id: string): string[] => [...new Set([...idList(value), id])];

function nextId(root: string, tasks: readonly NativeTask[]): number {
  const counter = readLocal(root, join(root, TASKS_DIR, HIGH_WATER), 64)?.toString("utf8").trim() ?? "0";
  const next = Math.max(Number(counter), ...tasks.map((task) => Number(task.id))) + 1;
  if (!/^\d+$/.test(counter) || !Number.isSafeInteger(next)) throw new Error("Invalid task high water mark");
  return next;
}

/** Creating the first task after a finished run clears that run's files; the id counter survives, so an id never names two tasks. */
export async function createTask(root: string, input: NewTask, beforeWrite: () => Promise<void>): Promise<NativeTask> {
  contained(tasksLock(root), root);
  return withLock(tasksLock(root), async () => {
    await beforeWrite();
    mkdirSync(join(root, TASKS_DIR), { recursive: true });
    const { tasks, unreadable } = readTaskFiles(root);
    if (unreadable) throw new Error("Cannot change a list with unreadable tasks");
    const id = String(nextId(root, tasks));
    const finished = tasks.length > 0 && !tasks.some(isOpen);
    if (!finished && tasks.length >= TASK_LIMIT) throw new Error(`The task list is at its ${TASK_LIMIT}-task limit`);
    const { text, task: candidate } = prepare({ id, subject: input.subject, description: input.description, activeForm: input.activeForm, status: "pending", owner: "", blocks: [], blockedBy: [], metadata: input.metadata });
    if (!finished) checkFinal(tasks, candidate);
    writeFileAtomic(contained(join(root, TASKS_DIR, HIGH_WATER), root), id);
    writeText(root, id, text);
    if (finished) for (const task of tasks) removeFile(contained(taskFile(root, task.id), root));
    return readTaskFiles(root).tasks.find((task) => task.id === id) ?? refuseUnreadable(id);
  });
}

function refuseUnreadable(id: string): never {
  throw new Error(`Task #${id} was written but cannot be read back`);
}

function checkFinal(tasks: readonly NativeTask[], candidate: NativeTask): void {
  if (candidate.isFinal && holdsFinal() && tasks.some((t) => t.id !== candidate.id && t.isFinal && t.run === candidate.run)) {
    throw new Error("This run already has a final task");
  }
}

function checkGraph(tasks: readonly NativeTask[]): void {
  const edges = new Map(tasks.map((task) => [task.id, new Set(task.blocks)]));
  for (const task of tasks) for (const id of task.blockedBy) edges.get(id)?.add(task.id);
  const visiting = new Set<string>();
  function visit(id: string): void {
    if (visiting.has(id)) throw new Error("Task dependency cycle");
    const next = edges.get(id);
    if (!next) return;
    visiting.add(id);
    for (const child of next) visit(child);
    visiting.delete(id);
    edges.delete(id);
  }
  for (const task of tasks) visit(task.id);
}

async function checkVerdict(root: string, task: NativeTask, change: TaskChange): Promise<{ refusal?: string; notice?: string }> {
  if (!task.isFinal || !holdsFinal()) return {};
  const blocked = change.metadata?.blocked;
  const givesUp = change.status === "deleted" || (typeof blocked === "string" && blocked !== "");
  if (!givesUp && change.status !== "completed") return {};
  const ledger = readLedger(readLocal(root, join(root, LEDGER))?.toString("utf8") ?? "{}");
  if (ledger.kind === "refused") return { refusal: INVALID_LEDGER_REASON };
  const log = `omca_evidence_log(evidence_type="final_verification", command="<what the review covered>", output_snippet="<the verdict>", task_id="${task.id}"`;
  const ref = { list: TASKS_DIR, run: task.run, id: task.id };
  if (change.status === "completed") {
    const verdict = passingVerdict(ledger.entries, ref);
    const tree = verdict === undefined ? "changed" : await compareTree(root, verdict);
    if (tree === "matches") return {};
    if (tree === "unfinished") return { notice: UNCHECKED_TREE };
    return { refusal: `Task #${task.id} '${task.subject}' is the final task of run '${task.run}', and no passing final verification names it. Review the run, then record the verdict: ${log}, exit_code=0). If the review finds a gap, fix it and review again.` };
  }
  if (ledger.entries.some((entry) => namesTask(entry, ref))) return {};
  return { refusal: `Task #${task.id} is the final task of run '${task.run}', and no final verification names it. Record the verdict first: ${log}, exit_code=<0 for COMPLETE, 1 for INCOMPLETE>).` };
}

function merged(root: string, task: NativeTask, change: TaskChange): StoredTask {
  const stored = readStored(root, task.id);
  const metadata: Record<string, unknown> = { ...(isRecord(stored.metadata) ? stored.metadata : {}) };
  for (const [key, value] of Object.entries(change.metadata ?? {})) {
    if (value === null) delete metadata[key];
    else metadata[key] = value;
  }
  const { taskId: _taskId, addBlocks = [], addBlockedBy = [], metadata: _metadata, ...fields } = change;
  return {
    ...stored,
    ...fields,
    blocks: [...new Set([...idList(stored.blocks), ...addBlocks])],
    blockedBy: [...new Set([...idList(stored.blockedBy), ...addBlockedBy])],
    metadata,
  };
}

/** The changed task, or null once deleted. `notice` says what completing it could not check. */
export async function updateTask(root: string, change: TaskChange, beforeWrite: () => Promise<void>): Promise<(NativeTask & { notice?: string }) | null> {
  contained(tasksLock(root), root);
  return withLock(tasksLock(root), async () => {
    await beforeWrite();
    const { tasks, unreadable } = readTaskFiles(root);
    if (unreadable) throw new Error("Cannot change a list with unreadable tasks");
    const task = tasks.find(({ id }) => id === change.taskId);
    if (task === undefined) throw new Error(`Task #${change.taskId} is not on the list`);
    const prepared = change.status === "deleted" ? undefined : prepare(merged(root, task, change));
    if (prepared !== undefined && task.isFinal && holdsFinal() && (!prepared.task.isFinal || prepared.task.run !== task.run)) {
      throw new Error(`Task #${task.id} is the final task of run '${task.run}', and it stays final.`);
    }
    const candidate = prepared?.task ?? task;
    checkFinal(tasks, candidate);
    if (candidate.isFinal && holdsFinal()) {
      if (!task.isFinal && (!isOpen(candidate) || !isOpen(task))) throw new Error("Mark an open task final before closing it");
      if (change.status === "completed" && openBlockers(candidate, tasks).length > 0) throw new Error("Final task has open dependencies");
    }
    const { refusal, notice } = await checkVerdict(root, candidate, change);
    if (refusal !== undefined) throw new Error(refusal);
    const { addBlocks = [], addBlockedBy = [] } = change;
    for (const id of [...addBlocks, ...addBlockedBy]) {
      if (id === task.id) throw new Error(`Task #${id} cannot block itself`);
      if (!tasks.some((other) => other.id === id)) throw new Error(`Task #${id} is not on the list`);
    }
    const changes = new Map<string, string>();
    if (prepared === undefined) {
      for (const other of tasks) {
        if (other.id === task.id || (!other.blocks.includes(task.id) && !other.blockedBy.includes(task.id))) continue;
        const stored = readStored(root, other.id);
        changes.set(other.id, prepare({ ...stored, blocks: idList(stored.blocks).filter((id) => id !== task.id), blockedBy: idList(stored.blockedBy).filter((id) => id !== task.id) }).text);
      }
      for (const [id, text] of changes) writeText(root, id, text);
      removeFile(contained(taskFile(root, task.id), root));
      return null;
    }
    checkGraph(tasks.map((other) => other.id === task.id ? candidate : other));
    changes.set(task.id, prepared.text);
    for (const id of addBlocks) {
      const other = readStored(root, id);
      changes.set(id, prepare({ ...other, blockedBy: withId(other.blockedBy, task.id) }).text);
    }
    for (const id of addBlockedBy) {
      const other = readStored(root, id);
      changes.set(id, prepare({ ...other, blocks: withId(other.blocks, task.id) }).text);
    }
    for (const [id, text] of changes) writeText(root, id, text);
    const written = readTaskFiles(root).tasks.find(({ id }) => id === task.id) ?? refuseUnreadable(task.id);
    return { ...written, ...(notice !== undefined && { notice }) };
  });
}
