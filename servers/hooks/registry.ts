import { isSafeId } from "../../src/core/session-id.ts";
import { handle as commentGate } from "./comment-gate.ts";
import { handle as finalTaskGuard } from "./final-task-guard.ts";
import { handle as contextInjector } from "./context-injector.ts";
import { handle as emptyTaskResponse } from "./empty-task-response.ts";
import { handle as failureRecovery } from "./failure-recovery.ts";
import { handle as guidance } from "./guidance.ts";
import { handle as keywordDetector } from "./keyword-detector.ts";
import { handle as modNotice } from "./mod-notice.ts";
import { type Session, touchSession } from "./session-state.ts";
import { handle as sessionStart } from "./session-start.ts";
import { handle as slashModeDetector } from "./slash-mode-detector.ts";
import { restoreRuns, stampIfDue } from "./status-file.ts";
import { handle as stopGates } from "./stop-gates.ts";
import { handle as subagentContext } from "./subagent-context.ts";
import { handle as taskCompleted, reportUnchecked } from "./task-completed.ts";
import { handle as taskTouch } from "./task-touch.ts";
import { handle as verificationRecorder } from "./verification-recorder.ts";

/** The hook payload as the handlers see it: object-valued fields already decoded. */
export type Payload = Readonly<Record<string, unknown>> & { readonly event: string };

export type Output = {
  systemMessage?: string;
  decision?: "block";
  reason?: string;
  hookSpecificOutput?: { hookEventName: string; [field: string]: unknown };
};

export type Context = { root: string; now: number; session: Session | undefined };

export type Handler = (payload: Payload, context: Context) => Output | undefined | Promise<Output | undefined>;

export const REGISTRY: Readonly<Record<string, readonly (readonly [string, Handler])[]>> = {
  PreToolUse: [
    ["final-task-guard", finalTaskGuard],
    ["comment-gate", commentGate],
    ["empty-task-response", emptyTaskResponse],
  ],
  PostToolUse: [
    ["verification-recorder", verificationRecorder],
    ["context-injector", contextInjector],
    ["task-touch", taskTouch],
    ["task-completed", reportUnchecked],
  ],
  PostToolUseFailure: [
    ["failure-recovery", failureRecovery],
    ["verification-recorder", verificationRecorder],
  ],
  UserPromptSubmit: [
    ["mod-notice", modNotice],
    ["guidance", guidance],
    ["keyword-detector", keywordDetector],
  ],
  UserPromptExpansion: [
    ["guidance", guidance],
    ["slash-mode-detector", slashModeDetector],
  ],
  SubagentStart: [["subagent-context", subagentContext]],
  TaskCompleted: [["task-completed", taskCompleted]],
  Stop: [["stop-gates", stopGates]],
  SessionStart: [["session-start", sessionStart]],
};

const OBJECT_FIELDS = ["tool_input", "tool_response", "background_tasks", "session_crons"];

// The client substitutes an absent path as "", an object as JSON, and a string as the raw
// string, so text that is not JSON is the field's own string value.
function decode(value: unknown): unknown {
  if (typeof value !== "string") return value;
  if (value === "") return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export function payloadOf(args: Readonly<Record<string, unknown>> & { event: string }): Payload {
  return { ...args, ...Object.fromEntries(OBJECT_FIELDS.map((field) => [field, decode(args[field])])) };
}

export const isDeny = (output: Output): boolean => output.hookSpecificOutput?.permissionDecision === "deny";
export const isBlock = (output: Output): boolean => output.decision === "block";

function combine(answers: readonly Output[]): Output {
  const messages = answers.flatMap(({ systemMessage }) => (systemMessage === undefined ? [] : [systemMessage]));
  const output = combineDecision(answers);
  return messages.length === 0 ? output : { ...output, systemMessage: messages.join("\n\n") };
}

function combineDecision(answers: readonly Output[]): Output {
  const decisive = answers.find(isDeny) ?? answers.find(isBlock);
  if (decisive !== undefined) return decisive;
  let merged: Output["hookSpecificOutput"];
  for (const { hookSpecificOutput: next } of answers) {
    if (next === undefined) continue;
    if (merged === undefined) {
      merged = { ...next };
      continue;
    }
    const context = [merged.additionalContext, next.additionalContext].filter((text) => typeof text === "string");
    merged = { ...next, ...merged, ...(context.length > 0 && { additionalContext: context.join("\n\n") }) };
  }
  return merged === undefined ? {} : { hookSpecificOutput: merged };
}

function sessionOf(id: unknown): Session | undefined {
  if (typeof id !== "string" || id === "") return undefined;
  if (isSafeId(id)) return touchSession(id);
  console.error(`omca: ignoring hook session state for an unsafe session id ${JSON.stringify(id)}`);
  return undefined;
}

export async function dispatch(payload: Payload, root: string, now = Date.now(), registry = REGISTRY): Promise<Output> {
  const handlers = Object.hasOwn(registry, payload.event) ? registry[payload.event] : undefined;
  if (handlers === undefined) {
    console.error(`omca: omca_hook has no handlers for event ${JSON.stringify(payload.event)}`);
    return {};
  }
  const context: Context = { root, now, session: sessionOf(payload.session_id) };
  if (context.session !== undefined) {
    try {
      restoreRuns(root, context.session);
    } catch (error) {
      console.error(`omca: could not restore the runs of session ${context.session.id}:`, error);
    }
  }
  const answers: Output[] = [];
  for (const [name, handler] of handlers) {
    try {
      const answer = await handler(payload, context);
      if (answer !== undefined) answers.push(answer);
    } catch (error) {
      console.error(`omca: ${payload.event} handler ${name} failed:`, error);
    }
  }
  if (context.session !== undefined) {
    try {
      stampIfDue(root, context.session, now);
    } catch (error) {
      console.error(`omca: could not stamp the status file for session ${context.session.id}:`, error);
    }
  }
  return combine(answers);
}
