import type { NativeTask } from "../src/core/native-tasks.ts";
import { changeRow, hasChanges, ownTasks, type RunSummary, runSummary, type TaskChanges, taskChanges } from "../src/core/run-line.ts";
import { isRecord } from "../src/core/tool-input.ts";
import { glyphs } from "../src/core/ui-kit.ts";
import type { Features } from "./dispatch.ts";
import { type Host, reason, resolvedSession } from "./host.ts";
import { kitOf, Line } from "./ui.ts";

// The engine draws the turn line's mark in a column this wide, and the row starts under the line's words.
const MARK_CELLS = 2;
// The row's plain text is the whole line: the engine shows its first line wherever no hook draws it.
const UNCUT_COLUMNS = 10_000;

// The list as the main turn started.
let before: readonly NativeTask[] | undefined;

async function listOf(host: Host): Promise<readonly NativeTask[] | undefined> {
  const { value } = await host.state.tasks.get();
  return value === undefined || value.error !== null ? undefined : value.tasks;
}

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isIds = (value: unknown): value is string[] => Array.isArray(value) && value.every((id) => typeof id === "string");

// The transcript is editable, so a row's `data` is read for its shape before it is drawn.
function rowOf(data: unknown): { summary: RunSummary; changes: TaskChanges } | undefined {
  if (!isRecord(data) || !isRecord(data.summary) || !isRecord(data.changes)) return undefined;
  const { name, done, total, running, blocked, isOpen } = data.summary;
  const { created, completed, started, isFinalDone } = data.changes;
  if (typeof name !== "string" || !isCount(done) || !isCount(total) || !isIds(running) || !isIds(blocked) || typeof isOpen !== "boolean") return undefined;
  if (!isCount(created) || !isIds(completed) || !isIds(started) || !isIds(data.changes.blocked) || typeof isFinalDone !== "boolean") return undefined;
  return {
    summary: { name, done, total, running, blocked, isOpen },
    changes: { created, completed, started, blocked: data.changes.blocked, isFinalDone },
  };
}

export const taskRows: Features = {
  "turn.start": {
    async pre(host, e) {
      if (e.agentId === undefined) before = await listOf(host);
      return undefined;
    },
  },
  "turn.complete": {
    async post(host, e) {
      if (e.agentId !== undefined) return undefined;
      const after = await listOf(host);
      const start = before;
      before = undefined;
      if (start === undefined || after === undefined) return undefined;
      const { value: runs = [] } = await host.state.runs.get();
      const summary = runSummary(ownTasks(after, runs));
      if (summary === undefined) return undefined;
      const changes = taskChanges(start, after, summary.name);
      if (!hasChanges(changes)) return undefined;
      const pieces = changeRow(summary, changes, glyphs(resolvedSession().glyphTier), UNCUT_COLUMNS);
      try {
        const appended = await host.session.appendTaskRow(pieces.map((piece) => piece.text).join(""), { summary, changes });
        if (appended.deny !== undefined) host.log(`task-rows: the row was refused: ${appended.deny}`);
      } catch (error) {
        host.log(`task-rows: appending a row failed: ${reason(error)}`);
      }
      return undefined;
    },
  },
  "ui.render taskrow": {
    pre(host, e) {
      if (e.surface !== "terminal") return undefined;
      const row = rowOf(e.props.data);
      if (row === undefined) return undefined;
      const kit = kitOf(host.ui.resolve(e), e.surface);
      const columns = (e.viewport?.columns ?? 80) - MARK_CELLS;
      const pieces = changeRow(row.summary, row.changes, glyphs(resolvedSession().glyphTier), columns);
      return { answer: kit.Box({ key: "omca-task-row", flexDirection: "row", paddingLeft: MARK_CELLS, children: [Line(kit, pieces)] }) };
    },
  },
};
