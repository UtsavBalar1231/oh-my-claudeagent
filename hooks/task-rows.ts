import type { RenderElement } from "claude-code";
import type { NativeTask } from "../src/core/native-tasks.ts";
import { changeRow, hasChanges, ownTasks, type RunSummary, runSummary, type TaskChanges, taskChanges } from "../src/core/run-line.ts";
import { receiptBar, receiptFacts, receiptFrom, type RunReceipt, runReceipt, type RunStart } from "../src/core/run-receipt.ts";
import { spritePng } from "../src/core/sprites.ts";
import { isRecord } from "../src/core/tool-input.ts";
import { COLUMN_GAP, type Glyphs, glyphs } from "../src/core/ui-kit.ts";
import { TONE_KEYS, wrapPieces } from "../src/core/visual.ts";
import type { Features } from "./dispatch.ts";
import { type Host, isSpoken, reason, resolvedSession } from "./host.ts";
import { boxOf, measure } from "./mascot-player.ts";
import { probePictures } from "./pictures.ts";
import { label, sides } from "./rows.ts";
import * as evidence from "./tabs/evidence.ts";
import { type Kit, kitOf, Line } from "./ui.ts";

const CONDUCTOR = "oh-my-claudeagent:orchestrator";

// The engine draws the turn line's mark in a column this wide, and the row starts under the line's words.
const MARK_CELLS = 2;
// The row's plain text is the whole line: the engine shows its first line wherever no hook draws it.
const UNCUT_COLUMNS = 10_000;

// The list as the main turn started.
let before: readonly NativeTask[] | undefined;
let turn: RunStart | undefined;

async function listOf(host: Host): Promise<readonly NativeTask[] | undefined> {
  const { value } = await host.state.tasks.get();
  return value === undefined || value.error !== null ? undefined : value.tasks;
}

// When each run this process saw begin did so, and what the session had cost by then.
const starts = new Map<string, RunStart>();

async function costNow(host: Host): Promise<number | null> {
  try {
    return (await host.session.usage()).cost?.usd ?? null;
  } catch (error) {
    host.log(`task-rows: cannot read the session's cost: ${reason(error)}`);
    return null;
  }
}

async function receiptOf(host: Host, tasks: readonly NativeTask[], run: string): Promise<RunReceipt> {
  await evidence.sync(host, await host.session.root()).catch((error: unknown) => host.log(`task-rows: cannot read the ledger: ${reason(error)}`));
  const [{ value: ledger }, { value: agents = {} }, at, costUsd] = await Promise.all([host.state.ledger.get(), host.state.agents.get(), host.clock.now(), costNow(host)]);
  const start = starts.get(run);
  starts.delete(run);
  return runReceipt(tasks, run, start, { at, costUsd, checks: ledger?.entries ?? [], agents: Object.values(agents) });
}

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isIds = (value: unknown): value is string[] => Array.isArray(value) && value.every((id) => typeof id === "string");

// The transcript is editable, so a row's `data` is read for its shape before it is drawn.
function rowOf(data: unknown): { summary: RunSummary; changes: TaskChanges; receipt: RunReceipt | undefined } | undefined {
  if (!isRecord(data) || !isRecord(data.summary) || !isRecord(data.changes)) return undefined;
  const { name, done, total, running, blocked, isOpen } = data.summary;
  const { created, completed, started, isFinalDone } = data.changes;
  if (typeof name !== "string" || !isCount(done) || !isCount(total) || !isIds(running) || !isIds(blocked) || typeof isOpen !== "boolean") return undefined;
  if (!isCount(created) || !isIds(completed) || !isIds(started) || !isIds(data.changes.blocked) || typeof isFinalDone !== "boolean") return undefined;
  return {
    summary: { name, done, total, running, blocked, isOpen },
    changes: { created, completed, started, blocked: data.changes.blocked, isFinalDone },
    receipt: receiptFrom(data.receipt),
  };
}

async function appendRow(host: Host, start: readonly NativeTask[], after: readonly NativeTask[], run: string): Promise<void> {
  const summary = runSummary(ownTasks(after, [run]));
  if (summary === undefined) return;
  const changes = taskChanges(start, after, run);
  if (!hasChanges(changes)) return;
  // A run begins with the turn that first starts or finishes one of its tasks. One already under way
  // when this process first saw it began at a time nobody noted.
  const isFresh = !start.some((task) => task.run === run && task.status !== "pending");
  const hasBegun = changes.started.length > 0 || changes.completed.length > 0 || changes.isFinalDone;
  if (turn !== undefined && isFresh && hasBegun && !starts.has(run)) starts.set(run, turn);
  const pieces = changeRow(summary, changes, glyphs(resolvedSession().glyphTier), UNCUT_COLUMNS);
  const receipt = changes.isFinalDone ? await receiptOf(host, after, run) : undefined;
  try {
    const appended = await host.session.appendTaskRow(pieces.map((piece) => piece.text).join(""), { summary, changes, ...(receipt === undefined ? {} : { receipt }) });
    if (appended.deny !== undefined) host.log(`task-rows: the row was refused: ${appended.deny}`);
  } catch (error) {
    host.log(`task-rows: appending a row failed: ${reason(error)}`);
  }
}

export const taskRows: Features = {
  "turn.start": {
    async pre(host, e) {
      if (e.agentId !== undefined) return undefined;
      before = await listOf(host);
      turn = { at: await host.clock.now(), costUsd: await costNow(host) };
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
      // One turn can move more than one run on, and each gets a row of its own.
      for (const run of runs) await appendRow(host, start, after, run);
      return undefined;
    },
  },
  "ui.render taskrow": {
    async pre(host, e) {
      if (e.surface !== "terminal") return undefined;
      const row = rowOf(e.props.data);
      if (row === undefined) return undefined;
      const { glyphTier } = resolvedSession();
      const g = glyphs(glyphTier);
      const kit = kitOf(host.ui.resolve(e), e.surface, { tier: glyphTier });
      const columns = (e.viewport?.columns ?? 80) - MARK_CELLS;
      if (row.receipt !== undefined) return { answer: await receiptCard(host, kit, g, e.requestId, row.summary.name, row.receipt, columns) };
      return { answer: kit.Box({ key: "omca-task-row", flexDirection: "row", paddingLeft: MARK_CELLS, children: [Line(kit, changeRow(row.summary, row.changes, g, columns))] }) };
    },
  },
};

const CARD_COLUMNS = 96;
// A border and a column of padding on each side.
const CARD_FRAME = 4;
const FACE_ROWS = 3;
const MIN_FACTS = 40;

/** A finished run's card in the conversation: its plan as a full bar, then what it took. */
async function receiptCard(host: Host, kit: Kit, g: Glyphs, requestId: string, name: string, receipt: RunReceipt, columns: number): Promise<RenderElement> {
  await measure(host);
  const spoken = await isSpoken(host);
  const width = Math.min(CARD_COLUMNS, columns - 1);
  const box = boxOf(FACE_ROWS);
  const room = width - CARD_FRAME;
  const key = "omca-receipt-face";
  // Block characters would make the face the largest thing in the conversation, so only a picture is drawn here.
  const face = spoken || box === "blocks" || room - box.columns - COLUMN_GAP < MIN_FACTS ? null : kit.mascot(CONDUCTOR, "done", key, 0, box);
  if (face !== null && box !== "blocks") probePictures(host, requestId, key, { png: spritePng("orchestrator", "done", 0, box) });
  const cells = face === null || box === "blocks" ? room : room - box.columns - COLUMN_GAP;
  const rows = [sides([label(name)], [{ text: `${g.check} `, color: TONE_KEYS.ok }, { text: "finished", color: TONE_KEYS.ok }], cells, g.ellipsis), ...(spoken ? [] : [receiptBar(receipt.stages, cells, g)]), ...wrapPieces(receiptFacts(receipt, g), cells)];
  const words = kit.Box({ flexDirection: "column", width: cells, children: rows.map((pieces) => Line(kit, pieces)) });
  const card = kit.Box({
    key: "omca-receipt",
    width,
    flexDirection: "row",
    columnGap: COLUMN_GAP,
    borderStyle: g.tier === "ascii" ? "classic" : "round",
    borderColor: TONE_KEYS.plan,
    paddingX: 1,
    children: [...(face === null ? [] : [face]), words],
  });
  return kit.Box({ key: "omca-task-row", paddingLeft: MARK_CELLS, marginTop: 1, children: [card] });
}
