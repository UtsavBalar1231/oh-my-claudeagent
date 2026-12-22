import { type NativeTask, parseTask, taskListDir, withHistory } from "../src/core/native-tasks.ts";
import { isRecord } from "../src/core/tool-input.ts";
import type { Features } from "./dispatch.ts";
import { type Host, reason, sessionOf, update } from "./host.ts";
import * as pane from "./pane.ts";
import { reset as resetTab } from "./tabs/tasks.ts";
import { hasTaskTools } from "./task-tools.ts";

export const TASK_COMMAND = "tasklist";

// The list as the last successful sync read it, for a row that must not redraw on each write to the tasks atom.
let synced: readonly NativeTask[] = [];

export const taskSubject = (id: string): string | undefined => synced.find((task) => task.id === id)?.subject;

async function readList(host: Host, dir: string): Promise<NativeTask[]> {
  if (!(await host.fs.exists(dir))) return [];
  const entries = await host.fs.list(dir);
  const names = entries.filter(({ name, kind }) => kind === "file" && name.endsWith(".json") && !name.startsWith(".")).map(({ name }) => name);
  // Claude Code deletes a finished list's files on its own, so one can go between the listing and its read.
  const texts = await Promise.all(names.map((name) => host.fs.read(`${dir}/${name}`).catch(() => "")));
  return texts.flatMap((text) => parseTask(text) ?? []);
}

/**
 * Reads this session's list into the tab's atom. Claude Code stores it under the id
 * `CLAUDE_CODE_TASK_LIST_ID` names, else under the session's own.
 */
export async function sync(host: Host, forgotten?: string): Promise<void> {
  const [{ platform, config }, sessionId, named] = await Promise.all([sessionOf(host), host.session.id(), host.env.CLAUDE_CODE_TASK_LIST_ID()]);
  const list = named === undefined || named === "" ? sessionId : named;
  let read: NativeTask[] = [];
  let error: string | null = null;
  if (config === undefined) {
    error = "None of HOME, USERPROFILE or CLAUDE_CONFIG_DIR is set";
  } else {
    try {
      read = await readList(host, taskListDir(platform, config, list));
    } catch (failure) {
      error = reason(failure);
    }
  }
  const hasTools = read.length > 0 || (await hasTaskTools(host));
  await update(host.state.tasks, (previous) => {
    const tasks = withHistory(previous?.list === list ? previous.tasks : [], read, forgotten);
    if (error === null) synced = tasks;
    const next = { tasks, hasTools, isCleared: read.length === 0 && tasks.length > 0, error, list };
    return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
  });
}

const createdId = (result: unknown): string | undefined => {
  const task = isRecord(result) ? result.task : undefined;
  return isRecord(task) && typeof task.id === "string" ? task.id : undefined;
};

// Sessions can share a list, one set by hand or handed on, so a run is this conversation's only once one of its own task calls wrote one of the run's tasks.
async function takeRun(host: Host, id: string | undefined): Promise<void> {
  const run = synced.find((task) => task.id === id)?.run ?? "";
  if (run !== "") await update(host.state.runs, (runs = []) => (runs.includes(run) ? runs : [...runs, run]));
}

export const taskList: Features = {
  "session.start": {
    async post(host) {
      await host.command.register({ name: TASK_COMMAND, description: "See Claude's task list whole: what runs now, what comes next, what waits, what is done; full takes the whole window", argumentHint: "[full]", immediate: true });
      await sync(host);
      return undefined;
    },
  },
  // `/resume` can move the session to another list, whose tasks may have the same numbers.
  "session.load": {
    async post(host) {
      resetTab();
      await sync(host);
      return undefined;
    },
  },
  // A completed list is deleted seconds later, so its last state is read as the call that finished it returns.
  "tool.call": {
    async post(host, e, result) {
      await sync(host, e.tool === "TaskUpdate" && e.status === "deleted" ? e.taskId : undefined);
      if (result.isError !== true && result.deny === undefined) await takeRun(host, e.tool === "TaskUpdate" ? e.taskId : createdId(result.result));
      return undefined;
    },
  },
  "turn.complete": {
    async post(host, e) {
      if (e.agentId === undefined) await sync(host);
      return undefined;
    },
  },
  "command.run": {
    async pre(host, e) {
      return { answer: await pane.open(host, e, "tasks", e.args.trim() === "full") };
    },
  },
};
