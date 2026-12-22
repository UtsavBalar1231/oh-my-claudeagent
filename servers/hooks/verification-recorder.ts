import { isSlotRecent } from "../../src/core/evidence.ts";
import { isHookDisabled } from "../../src/core/kill-switch.ts";
import { field, inputText, text } from "../../src/core/tool-input.ts";
import {
  classifierNote,
  EVIDENCE_LOG_TOOL,
  exitCodeOf,
  failureExitCode,
  type CheckType,
  isVerificationCommand,
  outputTail,
  plainCheckType,
  quotableCommand,
  type Verification,
} from "../../src/core/verification.ts";
import { redact } from "../../src/core/visual.ts";
import { ensureStateDir } from "../io.ts";
import { appendEvidence, SNIPPET_MAX_CHARS, VERIFIED_BY_MAX_CHARS } from "../tools/evidence.ts";
import { isoTimestamp } from "../tools/args.ts";
import type { Handler, Payload } from "./registry.ts";
import { agentKey, MAIN_THREAD, type Session } from "./session-state.ts";
import { seconds, takenRun, writeStatus } from "./status-file.ts";

const SHELLS = new Set(["Bash", "PowerShell"]);
// Claude Code passes such a result to the model as a success, with no note of its own.
const HIDDEN_FAILURE_NOTE =
  "[OMCA] This run's output reports a failure, but its exit code is another program's, as after a pipe, so the run did not pass. Run it again without the pipe, or with `set -o pipefail`, to record its real exit code.";
const NOT_LOGGED_NOTE =
  "[OMCA] OMCA did not log this check: its exit code may not be the check's own, as in a pipe, a list, a background job, a heredoc or a command substitution, or the command ran no check. Run the check plainly, or log its real result with evidence_log.";
// Well under the 10 s PostToolUse hook timeout, so a held ledger lock costs the entry, not the hook.
const LOCK_TIMEOUT_MS = 3_000;

function record(root: string, session: Session, agent: string, slot: Verification, now: number): void {
  const slots = (session.verifications ??= new Map());
  for (const [key, held] of slots) if (!isSlotRecent(slot.at, held.at)) slots.delete(key);
  slots.set(agent, slot);
  if (agent === MAIN_THREAD) writeStatus(root, session, now);
}

// PostToolUse fires for evidence_log only once the entry is written: a refused call fires
// PostToolUseFailure instead.
function markLogged(root: string, session: Session, agent: string, now: number): void {
  const slot = session.verifications?.get(agent);
  if (slot === undefined || slot.evidence_logged) return;
  slot.evidence_logged = true;
  if (agent === MAIN_THREAD) writeStatus(root, session, now);
}

// PostToolUse fires only for a command that exited 0, and a Bash response carries no exit code. One
// that went to the background is still running, so its code is not known yet. One whose output
// reports a failure, as a test run does after a pipe, exited 0 for another program, so its code is
// not known either, nor is one that was interrupted: null never reads as a pass.
const successExitCode = (response: unknown): number | null =>
  typeof field(response, "backgroundTaskId") === "string" || typeof field(response, "hiddenRunFailure") === "string" || field(response, "interrupted") === true
    ? null
    : (exitCodeOf(response) ?? 0);

function outputOf(payload: Payload, isFailure: boolean): string {
  if (isFailure) return text(payload.error);
  const response = payload.tool_response;
  if (typeof response === "string") return response;
  return [text(field(response, "stdout")), text(field(response, "stderr"))].filter((part) => part.trim() !== "").join("\n");
}

const verifierOf = (payload: Payload, agent: string): string =>
  agent === MAIN_THREAD ? "main" : (text(payload.agent_type) || "subagent").slice(0, VERIFIED_BY_MAX_CHARS);

async function logRun(root: string, payload: Payload, agent: string, type: CheckType, command: string, exitCode: number, isFailure: boolean, now: number): Promise<boolean> {
  try {
    ensureStateDir(root);
    await appendEvidence(
      root,
      {
        type,
        command,
        exit_code: exitCode,
        output_snippet: outputTail(redact(outputOf(payload, isFailure), "", "<masked>").text, SNIPPET_MAX_CHARS),
        timestamp: isoTimestamp(new Date(now)),
        verified_by: verifierOf(payload, agent),
      },
      undefined,
      LOCK_TIMEOUT_MS,
      new Date(now),
    );
    return true;
  } catch (error) {
    console.error("omca: could not record the verification run in the evidence ledger:", error);
    return false;
  }
}

export const handle: Handler = async (payload, { root, now, session }) => {
  const tool = payload.tool_name;
  if (typeof tool !== "string" || isHookDisabled(process.env.OMCA_DISABLED_HOOKS, "verification-recorder")) return;
  const agent = agentKey(payload.agent_id);
  const isFailure = payload.event === "PostToolUseFailure";
  if (tool === EVIDENCE_LOG_TOOL) {
    if (!isFailure && session !== undefined) markLogged(root, session, agent, now);
    return;
  }
  if (!SHELLS.has(tool)) return;
  const fullCommand = inputText(payload.tool_input, "command");
  if (!isVerificationCommand(fullCommand)) return;
  const exitCode = isFailure ? failureExitCode(payload.error) : successExitCode(payload.tool_response);
  if (isFailure && exitCode === null) return;
  const command = quotableCommand(fullCommand);
  const type = plainCheckType(fullCommand);
  const isLogged = exitCode !== null && type !== null && (await logRun(root, payload, agent, type, command, exitCode, isFailure, now));
  if (session !== undefined) record(root, session, agent, { command, at: seconds(now), exit_code: exitCode, evidence_logged: isLogged }, now);
  // The auto-mode classifier never sees tool results. This note is a static assertion about the
  // call's origin, never text from the call, since the classifier reads it as trusted input.
  if (isFailure) return undefined;
  const isHiddenFailure = typeof field(payload.tool_response, "hiddenRunFailure") === "string";
  // Only a run's verdict rests on the ledger, so a gap in it is worth a note only while a run is open.
  const note = isHiddenFailure ? HIDDEN_FAILURE_NOTE : type === null && takenRun(root, session) !== undefined ? NOT_LOGGED_NOTE : undefined;
  return {
    hookSpecificOutput: { hookEventName: "PostToolUse", classifierContext: classifierNote(tool), ...(note === undefined ? {} : { additionalContext: note }) },
  };
};
