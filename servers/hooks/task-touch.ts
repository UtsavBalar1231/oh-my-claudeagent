import { isHookDisabled } from "../../src/core/kill-switch.ts";
import { field, inputText } from "../../src/core/tool-input.ts";
import type { Handler } from "./registry.ts";
import { readTasks, taskIdOf, writeStatus } from "./status-file.ts";

const WORKING = new Set(["in_progress", "completed"]);

// Closing a task as blocked sets `metadata.blocked` and leaves the status as it was.
const closesAsBlocked = (input: unknown): boolean => {
  const blocked = field(field(input, "metadata"), "blocked");
  return typeof blocked === "string" && blocked !== "";
};

// Starting or closing a task of a run, as done or as blocked, takes that run on: a planning session creates
// tasks and links them without taking the run on, and a task in no run takes nothing. The status file keeps
// the names, so a resumed session answers for the same runs; it is written at once, ahead of the throttled stamp.
export const handle: Handler = (payload, { root, now, session }) => {
  if (session === undefined || isHookDisabled(process.env.OMCA_DISABLED_HOOKS, "task-touch")) return;
  if (payload.tool_name !== "TaskUpdate" || !(WORKING.has(inputText(payload.tool_input, "status")) || closesAsBlocked(payload.tool_input))) return;
  const taskId = taskIdOf(payload.tool_input);
  const run = readTasks(root, session.id).find(({ id }) => id === taskId)?.run;
  if (run === undefined || run === "" || session.takenRuns?.has(run) === true) return;
  (session.takenRuns ??= new Set()).add(run);
  writeStatus(root, session, now);
};
