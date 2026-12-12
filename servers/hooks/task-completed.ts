import { provesTask, readLedger } from "../../src/core/evidence.ts";
import { isHookDisabled } from "../../src/core/kill-switch.ts";
import { noPassingVerdictReason } from "../../src/core/refusals.ts";
import { INVALID_LEDGER_REASON } from "../../src/core/verification.ts";
import { readOrNull } from "../io.ts";
import type { Handler, Output, Payload } from "./registry.ts";
import { ledgerPath, readTaskList } from "./status-file.ts";

function finalTaskBlock({ task_id: taskId, session_id: sessionId }: Payload, root: string): Output | undefined {
  if (typeof taskId !== "string" || taskId === "" || typeof sessionId !== "string" || isHookDisabled(process.env.OMCA_DISABLED_HOOKS, "final-verification")) return undefined;
  const list = readTaskList(root, sessionId);
  const task = list.tasks.find(({ id }) => id === taskId);
  if (task?.isFinal !== true) return undefined;
  let text: string | null;
  try {
    text = readOrNull(ledgerPath(root));
  } catch (error) {
    console.error("omca: could not read the evidence ledger:", error);
    return { decision: "block", reason: INVALID_LEDGER_REASON };
  }
  const ledger = readLedger(text ?? "{}");
  if (ledger.kind === "refused") return { decision: "block", reason: INVALID_LEDGER_REASON };
  if (ledger.entries.some((entry) => provesTask(entry, { list: list.id, run: task.run, id: taskId }))) return undefined;
  return { decision: "block", reason: noPassingVerdictReason(taskId, task.subject, task.run) };
}

export const handle: Handler = (payload, { root }) => {
  if (isHookDisabled(process.env.OMCA_DISABLED_HOOKS, "task-completed")) return;
  return finalTaskBlock(payload, root);
};
