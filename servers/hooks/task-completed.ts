import { passingVerdict, readLedger } from "../../src/core/evidence.ts";
import { isHookDisabled } from "../../src/core/kill-switch.ts";
import { openBlockers } from "../../src/core/native-tasks.ts";
import { noPassingVerdictReason } from "../../src/core/refusals.ts";
import { INVALID_LEDGER_REASON } from "../../src/core/verification.ts";
import { compareTree, UNCHECKED_TREE } from "../tree-stamp.ts";
import { readOrNull } from "../io.ts";
import type { Handler, Output, Payload } from "./registry.ts";
import { ledgerPath, readTaskList } from "./status-file.ts";

async function finalTaskBlock({ task_id: taskId, session_id: sessionId }: Payload, root: string): Promise<Output | undefined> {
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
  const tree = verdict === undefined ? "changed" : await compareTree(root, verdict);
  if (tree === "matches") return undefined;
  if (tree === "unfinished") return { systemMessage: `Task #${taskId} can complete. ${UNCHECKED_TREE}` };
  return { decision: "block", reason: noPassingVerdictReason(taskId, task.subject, task.run) };
}

export const handle: Handler = (payload, { root }) => {
  if (isHookDisabled(process.env.OMCA_DISABLED_HOOKS, "task-completed")) return;
  return finalTaskBlock(payload, root);
};
