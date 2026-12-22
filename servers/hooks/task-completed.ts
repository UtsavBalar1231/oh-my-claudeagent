import { passingVerdict, readLedger } from "../../src/core/evidence.ts";
import { isHookDisabled } from "../../src/core/kill-switch.ts";
import { openBlockers } from "../../src/core/native-tasks.ts";
import { noPassingVerdictReason } from "../../src/core/refusals.ts";
import { field, inputText } from "../../src/core/tool-input.ts";
import { INVALID_LEDGER_REASON } from "../../src/core/verification.ts";
import { compareTree, UNCHECKED_TREE } from "../tree-stamp.ts";
import { readOrNull, runCheckout } from "../io.ts";
import type { Context, Handler, Output, Payload } from "./registry.ts";
import { ledgerPath, readTaskList, taskIdOf } from "./status-file.ts";

async function finalTaskBlock({ task_id: taskId, session_id: sessionId }: Payload, { root, session }: Context): Promise<Output | undefined> {
  if (typeof taskId !== "string" || taskId === "" || typeof sessionId !== "string" || isHookDisabled(process.env.OMCA_DISABLED_HOOKS, "final-verification")) return undefined;
  const list = readTaskList(root, sessionId);
  const task = list.tasks.find(({ id }) => id === taskId);
  if (task?.isFinal !== true) return undefined;
  if (openBlockers(task, list.tasks).length) return { decision: "block", reason: "Finish the open dependencies before completing the final task." };
  let text: string | null;
  try {
    text = readOrNull(ledgerPath(root));
  } catch (error) {
    console.error("omca: could not read the evidence ledger:", error);
    return { decision: "block", reason: INVALID_LEDGER_REASON };
  }
  const ledger = readLedger(text ?? "{}");
  if (ledger.kind === "refused") return { decision: "block", reason: INVALID_LEDGER_REASON };
  const verdict = passingVerdict(ledger.entries, { list: list.id, run: task.run, id: taskId });
  const checkout = runCheckout(root, task.worktree);
  if (checkout === undefined) return { decision: "block", reason: `Git does not list the run's worktree ${task.worktree} for this repository, so the code its verdict covered cannot be checked. If it was removed, set metadata.worktree of task #${taskId} to null, verify the code in this checkout, and log a new final_verification.` };
  const tree = verdict === undefined ? "changed" : await compareTree(checkout, verdict);
  if (tree === "matches") return undefined;
  if (tree === "unfinished") {
    if (session !== undefined) (session.uncheckedTasks ??= new Set()).add(taskId);
    return undefined;
  }
  return { decision: "block", reason: noPassingVerdictReason(taskId, task.subject, task.run) };
}

export const handle: Handler = (payload, context) => {
  context.session?.uncheckedTasks?.delete(String(payload.task_id));
  if (isHookDisabled(process.env.OMCA_DISABLED_HOOKS, "task-completed")) return;
  return finalTaskBlock(payload, context);
};

// Claude Code shows no message from a TaskCompleted hook, so the call that completed the task carries it.
export const reportUnchecked: Handler = ({ tool_name: tool, tool_input: input, tool_response: response }, { session }) => {
  if (tool !== "TaskUpdate") return;
  const taskId = taskIdOf(input);
  if (taskId === undefined || session?.uncheckedTasks?.delete(taskId) !== true) return;
  // Another plugin's TaskCompleted hook can still refuse what this one let through.
  if (inputText(input, "status") !== "completed" || field(response, "success") === false) return;
  const message = `Task #${taskId} completed. ${UNCHECKED_TREE}`;
  return { systemMessage: message, hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: message } };
};
