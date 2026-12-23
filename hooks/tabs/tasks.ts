import type { RenderElement } from "claude-code";
import { namesTask, passingVerdict } from "../../src/core/evidence.ts";
import { windowEnd } from "../../src/core/list-window.ts";
import { groupTasks, isOpen, type NativeTask, openBlockers, runState, TASK_TOOLS_OFF, type TaskGroup } from "../../src/core/native-tasks.ts";
import { type Lane, toolLabel } from "../../src/core/mission.ts";
import { planBar } from "../../src/core/plan-bar.ts";
import { trace, traceWords } from "../../src/core/trace.ts";
import { COLUMN_GAP, displayWidth, fitEnd, formatWhen, type Glyphs, KEYS, oneLine, padStart, shortType, wrapText } from "../../src/core/ui-kit.ts";
import { fitPieces, type Piece, piecesWidth, redact, type ThemeKey, TONE_KEYS, wrapPieces } from "../../src/core/visual.ts";
import { callsOf } from "../agents-tracker.ts";
import type { Input } from "../dispatch.ts";
import { type Host, reason, type State } from "../host.ts";
import { blanks, noticeRow, refocus, type TabView, type View } from "../pane.ts";
import { aimKeys, markdownUnits, resetOffset, ScrollRegion, type Unit } from "../regions.ts";
import { type Key, Keys, label, muted, Page, pressRow, rowCells, Section, sectionPieces, spaced, spaces } from "../rows.ts";
import { hasRowButtons, isRemote, Line } from "../ui.ts";
import { lanesOf } from "./agents.ts";
import * as evidence from "./evidence.ts";

const ROW = "task-";
const LINK = "link-";
const FOLD = "fold-";
const PAGE = "tasklist-page";
const PREVIEW = "tasklist-preview";
const BACK = "b";
const DONE_KEY = "d";
const WORDS = { loading: "Reading the task list", empty: "No tasks yet." };
const EMPTY_HINT = "Claude adds tasks here when it plans multi-step work.";
const CLEARED = "Finished. Claude Code cleared its list; the record stays here.";
const ASIDE_SHARE = 0.4;
const TITLE_ROWS = 2;
// A page this tall keeps a blank row under its title.
const ROOMY_ROWS = 14;
// What a list's heading says of its tasks: when they come, where a task's own page names its state.
const HEADINGS: Readonly<Record<GroupName, string>> = { Running: "Now", Ready: "Ready", Blocked: "Blocked", Waiting: "Later", Done: "Done" };
// The rows a preview of the current task needs to say anything: its heading and two of its lines.
const MIN_PREVIEW_ROWS = 4;
const TRACE_CELLS = 40;

type GroupName = TaskGroup["name"];
type Mark = { text: string; color: ThemeKey };
type Run = { name: string; tasks: readonly NativeTask[] };
type Item = { kind: "blank" | "rule" | "fold" | "task"; rows: number; id?: string; draw: (current: string | undefined) => RenderElement[] };
type Ledger = State["ledger"];

let opened: string | undefined;
let cursor: string | undefined;
let first = 0;
let laid: { ids: readonly string[]; itemOf: (id: string) => number; stopFrom: (from: number) => number; last: number } | undefined;
let isDoneShown = false;
let unfolded = new Set<string>();
let revealing: readonly string[] = [];

/** Forgets the open task, the folds and the place, as when the pane closes. */
export const reset = (): void => {
  opened = undefined;
  cursor = undefined;
  first = 0;
  laid = undefined;
  isDoneShown = false;
  unfolded = new Set();
  revealing = [];
  resetOffset(PAGE);
};

/** The key of the row the cursor is on: a task's by its id, or a fold's own. */
const rowKey = (stop: string) => (stop.startsWith(FOLD) ? stop : `${ROW}${stop}`);

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const shownText = (view: View, text: string) => redact(text, view.home, view.g.mask).text;
const firstLine = (text: string) => text.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
const sum = (heights: readonly number[]) => heights.reduce((total, rows) => total + rows, 0);

function markOf(g: Glyphs, group: GroupName, task?: NativeTask): Mark {
  if (task?.isFinal === true) return { text: g.final, color: TONE_KEYS.plan };
  switch (group) {
    case "Running":
      return { text: g.progress, color: TONE_KEYS.active };
    case "Ready":
      return { text: g.pending, color: TONE_KEYS.info };
    case "Blocked":
      return { text: g.blocked, color: TONE_KEYS.fail };
    case "Waiting":
      return { text: g.dot, color: TONE_KEYS.muted };
    case "Done":
      return { text: g.check, color: TONE_KEYS.ok };
  }
}

/** The run with work left in full, and every other run, and the tasks in none, to fold under it. */
function runsOf(tasks: readonly NativeTask[]): { main: Run; others: Run[] } {
  const named = runState(tasks)?.name ?? "";
  const hasOpen = (name: string) => tasks.some((task) => task.run === name && isOpen(task));
  const main = named !== "" && !hasOpen(named) && hasOpen("") ? "" : named;
  const names = [...new Set(tasks.map((task) => task.run))].filter((name) => name !== main).sort((a, b) => Number(a === "") - Number(b === ""));
  const runOf = (name: string): Run => ({ name, tasks: tasks.filter((task) => task.run === name) });
  return { main: runOf(main), others: names.map(runOf) };
}

// Blockers are looked up on the whole list, so a task in one run can wait on another run's.
const groupsOf = (run: Run, tasks: readonly NativeTask[]): TaskGroup[] =>
  groupTasks(tasks)
    .map((group) => ({ ...group, tasks: group.tasks.filter((task) => task.run === run.name) }))
    .filter((group) => group.tasks.length > 0);

/** What the list shows without opening a fold: the main run's groups, with every task in progress on the list under Running. */
function shownGroups(main: Run, tasks: readonly NativeTask[]): TaskGroup[] {
  return groupTasks(tasks)
    .map((group) => {
      const own = group.tasks.filter((task) => task.run === main.name);
      return { ...group, tasks: group.name === "Running" ? [...own, ...group.tasks.filter((task) => task.run !== main.name)] : own };
    })
    .filter((group) => group.tasks.length > 0);
}

const foldedGroups = (run: Run, tasks: readonly NativeTask[]): TaskGroup[] => groupsOf(run, tasks).filter((group) => group.name !== "Running");

const groupOf = (task: NativeTask, tasks: readonly NativeTask[]): GroupName => groupTasks(tasks).find((group) => group.tasks.includes(task))?.name ?? "Ready";

/** Every task in the order the list draws them, folded ones included. */
function orderOf(tasks: readonly NativeTask[]): string[] {
  const { main, others } = runsOf(tasks);
  return [...shownGroups(main, tasks), ...others.flatMap((run) => foldedGroups(run, tasks))].flatMap((group) => group.tasks.map((task) => task.id));
}

/** How far the run in view has come; undefined without tasks. */
export function progressOf(tasks: readonly NativeTask[]): { done: number; total: number } | undefined {
  if (tasks.length === 0) return undefined;
  const { main } = runsOf(tasks);
  return { done: doneCount(main, tasks), total: main.tasks.length };
}

const doneCount = (run: Run, tasks: readonly NativeTask[]) => groupsOf(run, tasks).find((group) => group.name === "Done")?.tasks.length ?? 0;
const tally = (run: Run, tasks: readonly NativeTask[]) => `${doneCount(run, tasks)} of ${run.tasks.length} done`;

/** What a fold holds, by state. */
function foldTally(run: Run, tasks: readonly NativeTask[], g: Glyphs): string {
  const groups = groupsOf(run, tasks);
  const count = (...names: GroupName[]) => sum(groups.filter((group) => names.includes(group.name)).map((group) => group.tasks.length));
  const parts: readonly (readonly [number, string])[] = [
    [count("Blocked"), "blocked"],
    [count("Running"), "running"],
    [count("Ready", "Waiting"), "open"],
    [count("Done"), "done"],
  ];
  return parts.flatMap(([size, word]) => (size === 0 ? [] : [`${size} ${word}`])).join(` ${g.dot} `);
}

// A waiting task names the open tasks it comes after, or the first and how many more; the final task is simply last.
// A running task without an owner says which run it is in when that is not the one shown.
function asideOf(view: View, task: NativeTask, group: GroupName, tasks: readonly NativeTask[], cap: number): string {
  if (group === "Running") {
    const from = task.run === runsOf(tasks).main.name ? "" : task.run || "other";
    return fitEnd(shownText(view, oneLine(task.owner || from)), cap, view.g.ellipsis);
  }
  if (group !== "Waiting") return "";
  if (task.isFinal) return "last";
  const open = openBlockers(task, tasks);
  const full = `after ${open.join(", ")}`;
  return displayWidth(full) <= cap ? full : `after ${open[0] ?? ""} +${open.length - 1}`;
}

// The engine keeps its focus by position, so a page that opens takes it to its own first key; a step to the next page leaves it on the key that was pressed.
async function press(host: Host, view: View, id: string, tasks: readonly NativeTask[], isStepping = false): Promise<void> {
  if (tasks.find((task) => task.id === id)?.isFinal === true) {
    try {
      await evidence.sync(host, await host.session.root());
    } catch (error) {
      host.log(`omca tasks could not read the ledger: ${reason(error)}`);
    }
  }
  opened = id;
  cursor = id;
  resetOffset(PAGE);
  resetOffset(PREVIEW);
  aimKeys(PAGE);
  host.ui.invalidate();
  if (isRemote(view.kit) || !isStepping) refocus(host, BACK, "tasks");
}

// The row it goes back to is drawn, its fold opened and the window carried to it.
function close(host: Host, id: string, tasks: readonly NativeTask[]): void {
  const task = tasks.find((one) => one.id === id);
  if (task !== undefined) {
    const { main } = runsOf(tasks);
    const group = groupOf(task, tasks);
    if (group !== "Running" && task.run !== main.name) unfolded.add(task.run);
    else if (group === "Done") isDoneShown = true;
  }
  opened = undefined;
  revealing = [id];
  aimKeys(undefined);
  host.ui.invalidate();
  refocus(host, `${ROW}${id}`, "tasks");
}

async function stepTo(host: Host, view: View, id: string, tasks: readonly NativeTask[], by: number): Promise<void> {
  const order = orderOf(tasks);
  const to = order[clamp(order.indexOf(id) + by, 0, order.length - 1)];
  if (to !== undefined && to !== id) await press(host, view, to, tasks, true);
}

type Columns = { id: number; aside: number };

/** The agent at work on a task: the one it was handed to by name, or whose brief quotes the task's subject. */
const agentOn = (task: NativeTask, lanes: readonly Lane[]): Lane | undefined =>
  lanes.find((lane) => lane.endedAt === null && task.subject !== "" && (lane.description === task.subject || lane.prompt.includes(task.subject)));

function traceRow(view: View, task: NativeTask, indent: number, lanes: readonly Lane[]): RenderElement[] {
  const lane = agentOn(task, lanes);
  if (lane === undefined) return [];
  const { g, width, now } = view;
  const cells = Math.min(TRACE_CELLS, Math.floor((width - indent) / 2));
  if (view.isSpoken) return [Line(view.kit, fitPieces([spaces(indent), muted(`${shortType(lane.type)}: ${traceWords(callsOf(lane.id, undefined))}`)], width, g.ellipsis))];
  const did = trace(callsOf(lane.id, undefined), lane, { from: lane.startedAt, to: now }, cells, view.isAscii);
  const doing = lane.tool === null ? [] : [spaces(COLUMN_GAP), muted(`${toolLabel(lane.tool.name)} ${shownText(view, lane.tool.detail)}`)];
  return [Line(view.kit, fitPieces([spaces(indent), ...did, ...doing], width, g.ellipsis))];
}

function taskItem(host: Host, view: View, task: NativeTask, group: GroupName, columns: Columns, tasks: readonly NativeTask[], lanes: readonly Lane[]): Item {
  const { g } = view;
  const width = rowCells(view);
  const mark = markOf(g, group, task);
  const lead: Piece[] = [{ text: mark.text, color: mark.color }, muted(` ${padStart(task.id, columns.id)}  `)];
  const leadCells = piecesWidth(lead);
  const aside = asideOf(view, task, group, tasks, columns.aside);
  const room = Math.max(1, width - leadCells - (columns.aside > 0 ? columns.aside + COLUMN_GAP : 0));
  const subject = fitEnd(shownText(view, task.subject), room, g.ellipsis);
  const subjectPiece: Piece = group === "Done" ? { text: subject, dimColor: true } : { text: subject };
  const body: Piece[] = [subjectPiece, spaces(width - leadCells - displayWidth(subject) - columns.aside)];
  const asidePieces = columns.aside > 0 ? [spaces(columns.aside - displayWidth(aside)), muted(aside)] : [];
  const beneath = group === "Running" ? traceRow(view, task, leadCells, lanes) : [];
  const why = task.blockedReason === "" ? beneath : [Line(view.kit, [spaces(leadCells), muted(fitEnd(shownText(view, oneLine(task.blockedReason)), width - leadCells, g.ellipsis))])];
  return {
    kind: "task",
    id: task.id,
    rows: 1 + why.length,
    draw: (current) => [
      pressRow(view, { key: `${ROW}${task.id}`, label: shownText(view, task.subject), lead, body, aside: asidePieces, isCurrent: current === task.id, onPress: () => press(host, view, task.id, tasks) }),
      ...why,
    ],
  };
}

function groupItems(host: Host, view: View, group: TaskGroup, idCells: number, tasks: readonly NativeTask[], lanes: readonly Lane[]): Item[] {
  const cap = Math.max(8, Math.floor(view.width * ASIDE_SHARE));
  const aside = Math.max(0, ...group.tasks.map((task) => displayWidth(asideOf(view, task, group.name, tasks, cap))));
  return group.tasks.map((task) => taskItem(host, view, task, group.name, { id: idCells, aside }, tasks, lanes));
}

function foldItem(view: View, key: string, head: readonly Piece[], tail: string, controlLabel: string, onPress: () => void): Item {
  const pieces = sectionPieces(view.g, rowCells(view), head, tail);
  return {
    kind: "fold",
    id: key,
    rows: 1,
    draw: (current) => [
      hasRowButtons(view.kit)
        ? pressRow(view, { key, label: controlLabel, body: pieces, isCurrent: current === key, onPress })
        : view.kit.Box({ key: `line-${key}`, flexDirection: "row", columnGap: COLUMN_GAP, children: [Line(view.kit, head), view.kit.Button({ key, label: controlLabel, plain: true, onPress: view.press(onPress) })] }),
    ],
  };
}

function itemsOf(host: Host, view: View, tasks: readonly NativeTask[], isRelaxed: boolean, lanes: readonly Lane[]): Item[] {
  const { kit, g } = view;
  const { main, others } = runsOf(tasks);
  const groups = shownGroups(main, tasks);
  const idCells = Math.max(0, ...tasks.map((task) => displayWidth(task.id)));
  const items: Item[] = [];
  const gap = () => {
    if (isRelaxed && items.length > 0) items.push({ kind: "blank", rows: 1, draw: () => [kit.Text({ children: [" "] })] });
  };
  const rule = (head: readonly Piece[]) => items.push({ kind: "rule", rows: 1, draw: () => [Line(kit, sectionPieces(g, view.width, head))] });
  const isOnlyDone = groups.every((group) => group.name === "Done");
  for (const group of groups) {
    const doneHead = [label(HEADINGS.Done), { text: ` ${g.check}`, color: TONE_KEYS.ok }, muted(` ${group.tasks.length}`)];
    gap();
    if (group.name !== "Done") {
      rule([label(HEADINGS[group.name])]);
    } else if (isOnlyDone) {
      rule(doneHead);
    } else {
      const word = isDoneShown ? "hide" : "show";
      items.push(foldItem(view, `${FOLD}done`, doneHead, isRemote(kit) ? word : "", `${isDoneShown ? "Hide" : "Show"} done`, () => toggleDone(host, tasks)));
      if (!isDoneShown) continue;
    }
    items.push(...groupItems(host, view, group, idCells, tasks, lanes));
  }
  for (const run of others) {
    const folded = foldedGroups(run, tasks);
    if (folded.length === 0) continue;
    const isOpened = unfolded.has(run.name);
    const name = run.name === "" ? "Other tasks" : oneLine(shownText(view, run.name));
    gap();
    items.push(
      foldItem(view, `${FOLD}run-${run.name}`, [label(name), muted(` ${foldTally(run, tasks, g)}`)], isOpened ? "hide" : "show", `${isOpened ? "Hide" : "Show"} ${name}`, () => toggleRun(host, run, tasks)),
    );
    if (isOpened) items.push(...folded.flatMap((group) => groupItems(host, view, group, idCells, tasks, lanes)));
  }
  return items;
}

const COUNTED: readonly (readonly [GroupName, string])[] = [
  ["Blocked", "blocked"],
  ["Running", "running"],
  ["Ready", "ready"],
  ["Waiting", "later"],
];

const countsOf = (groups: readonly TaskGroup[]): string[] =>
  COUNTED.flatMap(([name, word]) => {
    const count = groups.find((group) => group.name === name)?.tasks.length ?? 0;
    return count === 0 ? [] : [`${count} ${word}`];
  });

/** The run's name in full, wrapped to two rows at most, with its count at the right of the last. */
function nameRows(view: View, run: Run, tasks: readonly NativeTask[]): RenderElement[] {
  const { kit, g, width } = view;
  const count = tally(run, tasks);
  const name = oneLine(shownText(view, run.name));
  if (name === "") return [Line(kit, [muted(count)])];
  const wrapped = wrapText(name, width);
  const rows = wrapped.length > TITLE_ROWS ? [...wrapped.slice(0, TITLE_ROWS - 1), fitEnd(wrapped.slice(TITLE_ROWS - 1).join(" "), width, g.ellipsis)] : wrapped;
  const last = rows.at(-1) ?? "";
  const isBeside = displayWidth(last) + COLUMN_GAP + displayWidth(count) <= width;
  const drawn = rows.map((row, index) =>
    Line(kit, index === rows.length - 1 && isBeside ? [label(row), spaces(width - displayWidth(row) - displayWidth(count)), muted(count)] : [label(row)]),
  );
  return isBeside ? drawn : [...drawn, Line(kit, [spaces(width - displayWidth(count)), muted(count)])];
}

// The cursor moves into what opens, or out of what closes, and the window follows it: to the end of
// what opened first, then back up to the cursor if that left it above.
function revealCursor(host: Host, id: string | undefined, end?: string): void {
  cursor = id;
  revealing = id === undefined ? [] : [...(end === undefined ? [] : [end]), id];
  host.ui.invalidate();
  if (id !== undefined) refocus(host, rowKey(id), "tasks");
}

function toggleDone(host: Host, tasks: readonly NativeTask[]): void {
  const groups = shownGroups(runsOf(tasks).main, tasks);
  const done = groups.find((group) => group.name === "Done")?.tasks.map((task) => task.id) ?? [];
  const before = groups.filter((group) => group.name !== "Done").flatMap((group) => group.tasks.map((task) => task.id));
  isDoneShown = !isDoneShown;
  if (isDoneShown) revealCursor(host, done[0], done.at(-1));
  else revealCursor(host, cursor !== undefined && done.includes(cursor) ? before.at(-1) : cursor);
}

function toggleRun(host: Host, run: Run, tasks: readonly NativeTask[]): void {
  const ids = foldedGroups(run, tasks).flatMap((group) => group.tasks.map((task) => task.id));
  if (unfolded.delete(run.name)) revealCursor(host, cursor !== undefined && ids.includes(cursor) ? undefined : cursor);
  else {
    unfolded.add(run.name);
    revealCursor(host, ids[0], ids.at(-1));
  }
}

type Level = { isRelaxed: boolean; isSpaced: boolean };

const RELAXED: Level = { isRelaxed: true, isSpaced: true };
const COMPACT: Level = { isRelaxed: false, isSpaced: false };
// The blank rows around the bar give way first and those between the groups next; a list still too long then windows its rows.
const LEVELS: readonly Level[] = [RELAXED, { isRelaxed: true, isSpaced: false }, COMPACT];

/** The current task's brief under the list, in the rows the list leaves. */
function preview(view: View, task: NativeTask | undefined, room: number, top: number): { elements: RenderElement[]; rows: number } {
  const none = { elements: [], rows: 0 };
  if (task === undefined || room <= MIN_PREVIEW_ROWS) return none;
  const { kit, g, width } = view;
  // A brief that only repeats the title is no brief.
  if (task.description.trim() === task.subject.trim() && task.details.length === 0) return none;
  const units = briefUnits(view, task, PREVIEW);
  if (units.length === 0) return none;
  const height = Math.min(room - 2, sum(units.map((unit) => unit.rows)));
  const region = ScrollRegion({ kit, g, key: PREVIEW, left: 0, top: top + 2, width, height, units, layout: view.layout });
  return { elements: [...blanks(view, 1), Section(view, `#${task.id}`, task.blocks.length === 0 ? "" : `unlocks ${task.blocks.join(", ")}`), region], rows: height + 2 };
}

function list(host: Host, view: View, tasks: readonly NativeTask[], isCleared: boolean, lanes: readonly Lane[]): RenderElement[] {
  const { kit, g, width } = view;
  const isRemoteDrawing = isRemote(kit);
  const { main } = runsOf(tasks);
  const groups = shownGroups(main, tasks);
  const done = doneCount(main, tasks);
  const hasDoneFold = done > 0 && groups.some((group) => group.name !== "Done");
  const note = isCleared ? [kit.Text({ dimColor: true, children: [fitEnd(CLEARED, width, g.ellipsis)] })] : [];
  const names = nameRows(view, main, tasks);
  const bar = view.isSpoken ? [] : [Line(kit, planBar(main.tasks, tasks, width, g))];
  const toggle: Key[] = hasDoneFold ? [{ hotkey: DONE_KEY, label: isDoneShown ? "Hide done" : `Show ${done} done`, short: "Done", work: () => toggleDone(host, tasks) }] : [];
  const keys = Keys(view, "tasks-keys", toggle, countsOf(groups));
  const headOf = (level: Level) => [...names, ...blanks(view, level.isSpaced && bar.length > 0 ? 1 : 0), ...bar, ...note];
  const spacer = (level: Level) => (level.isSpaced ? 1 : 0);
  const fixedRows = (level: Level) => headOf(level).length + spacer(level) + 1;
  const relaxed = itemsOf(host, view, tasks, true, lanes);
  const compact = isRemoteDrawing ? relaxed : itemsOf(host, view, tasks, false, lanes);
  const itemsAt = (level: Level) => (level.isRelaxed ? relaxed : compact);
  const level = isRemoteDrawing ? RELAXED : (LEVELS.find((one) => fixedRows(one) + sum(itemsAt(one).map((item) => item.rows)) <= view.rows) ?? COMPACT);
  const items = itemsAt(level);
  const head = headOf(level);
  const top = head.length + spacer(level);
  const available = isRemoteDrawing ? Number.POSITIVE_INFINITY : Math.max(1, view.rows - fixedRows(level));
  const heights = items.map((item) => item.rows);
  const fits = sum(heights) <= available;
  const isRow = (item: Item | undefined) => item?.kind === "task" || item?.kind === "fold";
  // The window from an item: a row for the cue below always, one for the cue above past the first item,
  // and never a heading left as its last row with its tasks out of view.
  const stopFrom = (from: number): number => {
    let stop = windowEnd(heights, from, Math.max(1, available - 1 - (from > 0 ? 1 : 0)));
    while (stop > from + 1 && !isRow(items[stop - 1])) stop -= 1;
    while (stop < items.length && !isRow(items[stop - 1])) stop += 1;
    return stop;
  };
  const restFits = (from: number) => sum(heights.slice(from)) <= available - (from > 0 ? 1 : 0);
  const firstFitting = items.findIndex((_, from) => restFits(from));
  const last = fits ? 0 : firstFitting < 0 ? items.length - 1 : firstFitting;
  const stops = items.flatMap((item, index) => (item.id === undefined ? [] : [{ id: item.id, index }]));
  const current = stops.some(({ id }) => id === cursor) ? cursor : stops[0]?.id;
  const itemOf = (id: string) => stops.find((one) => one.id === id)?.index ?? 0;
  // A remote surface draws every row beside the terminal's own window, which it leaves as it is.
  if (!isRemoteDrawing) first = clamp(first, 0, last);
  for (const id of fits ? [] : revealing.filter((one) => stops.some((task) => task.id === one))) {
    const at = itemOf(id);
    if (at <= first) first = Math.max(0, at - 1);
    while (at >= stopFrom(first) && first < last) first += 1;
  }
  if (!isRemoteDrawing) revealing = [];
  const start = isRemoteDrawing ? 0 : first;
  const stop = fits || restFits(start) ? items.length : stopFrom(start);
  // Kept for a list that fits too: a preview that overflows brings the arrows to `scroll`.
  if (!isRemoteDrawing) laid = { ids: stops.map(({ id }) => id), itemOf, stopFrom, last };
  const cue = (text: string) => kit.Text({ dimColor: true, children: [fitEnd(text, width, g.ellipsis)] });
  const rows = items.slice(start, stop).flatMap((item) => item.draw(current));
  const hidden = (part: readonly Item[]) => {
    const count = part.filter((item) => item.kind === "task").length;
    return count > 0 ? `${count} more` : "more";
  };
  const above = start > 0 ? [cue(`${g.up} ${hidden(items.slice(0, start))}`)] : [];
  const below = stop < items.length ? [cue(`${g.down} ${hidden(items.slice(stop))}`)] : [];
  const shownRows = above.length + sum(heights.slice(start, stop)) + below.length;
  if (!fits && !isRemoteDrawing) {
    view.layout.lists.push({
      left: 0,
      top,
      width,
      height: shownRows,
      move: (by) => {
        first = clamp(first + by, 0, last);
      },
    });
  }
  const spacing = blanks(view, spacer(level));
  if (isRemoteDrawing) return [...head, ...spacing, ...rows, keys];
  const used = top + shownRows;
  const detail = fits ? preview(view, tasks.find((task) => task.id === current), view.rows - used - 1 - spacer(level), used) : { elements: [], rows: 0 };
  // The keys sit on the pane's last row; a windowed list adds one row past the body so the arrows reach `ui.scroll`.
  return [...head, ...spacing, ...above, ...rows, ...below, ...detail.elements, ...blanks(view, view.rows - used - detail.rows - 1), keys, ...(fits ? [] : blanks(view, 1))];
}

function linkUnits(host: Host, view: View, name: string, ids: readonly string[], task: NativeTask, tasks: readonly NativeTask[]): Unit[] {
  if (ids.length === 0) return [];
  const { kit, g, width } = view;
  const open = ids.filter((id) => tasks.some((other) => other.id === id && isOpen(other))).length;
  const idCells = Math.max(0, ...[...task.blockedBy, ...task.blocks].map((id) => displayWidth(`#${id}`)));
  const tail = name === "Waits for" && open > 0 ? `${open} open` : "";
  const rows = ids.map((id): Unit => {
    const other = tasks.find((one) => one.id === id);
    const number = muted(` ${padStart(`#${id}`, idCells)}  `);
    if (other === undefined) return { element: Line(kit, fitPieces([muted(g.dot), number, muted("not on the list")], width, g.ellipsis)), rows: 1 };
    const mark = markOf(g, groupOf(other, tasks), other);
    const lead: Piece[] = [{ text: mark.text, color: mark.color }, number];
    const room = rowCells(view) - piecesWidth(lead);
    const subject = fitEnd(shownText(view, other.subject), room, g.ellipsis);
    const body: Piece[] = [{ text: subject, ...(other.status === "completed" ? { dimColor: true as const } : {}) }, spaces(room - displayWidth(subject))];
    const element = pressRow(view, { key: `${LINK}${task.id}-${id}`, label: shownText(view, other.subject), lead, body, onPress: () => press(host, view, id, tasks) });
    return { element, rows: 1 };
  });
  return [{ element: Section(view, name, tail), rows: 1 }, ...rows];
}

function verdictUnits(view: View, task: NativeTask, list: string, ledger: Ledger | undefined): Unit[] {
  const { kit, g, width } = view;
  const one = (pieces: readonly Piece[]): Unit => ({ element: Line(kit, fitPieces(pieces, width, g.ellipsis)), rows: 1 });
  const head = { element: Section(view, "Verdict"), rows: 1 };
  if (ledger === undefined) return [head, one([muted("The evidence ledger has not been read yet.")])];
  if (ledger.error !== null) return [head, ...wrapPieces([{ text: shownText(view, ledger.error), color: TONE_KEYS.fail }], width).map(one)];
  const entry = ledger.entries.findLast((each) => namesTask(each, { list, run: task.run, id: task.id }));
  if (entry === undefined) return [head, one([muted(`No verdict names #${task.id} yet`)])];
  const isPass = passingVerdict(ledger.entries, { list, run: task.run, id: task.id }) !== undefined;
  const outcome: Piece[] = [
    { text: isPass ? g.check : g.cross, color: isPass ? TONE_KEYS.ok : TONE_KEYS.fail },
    { text: isPass ? " Passed" : entry.exitCode === 0 ? " Stale" : " Failed", bold: true },
    muted(` ${g.dot} exit ${entry.exitCode} ${g.dot} ${formatWhen(entry.at)}`),
  ];
  const said = firstLine(shownText(view, entry.snippet));
  return [head, one(outcome), ...(said === "" ? [] : [one([muted(said)])])];
}

/** What the task asks for, then its details, one a row. */
function briefUnits(view: View, task: NativeTask, key: string): Unit[] {
  const { kit, g, width } = view;
  const details = task.details.map(({ name, text }) => ({ element: Line(kit, fitPieces([muted(`${name}  `), { text: shownText(view, text) }], width, g.ellipsis)), rows: 1 }));
  return spaced(view, [task.description.trim() === "" ? [] : markdownUnits(kit, shownText(view, task.description), width, key), details]);
}

async function page(host: Host, view: View, task: NativeTask, tasks: readonly NativeTask[], list: string): Promise<RenderElement[]> {
  const { kit, g, width } = view;
  const group = groupOf(task, tasks);
  const mark = markOf(g, group, task);
  const wrapped = wrapPieces([muted(`#${task.id}`), { text: " " }, { text: shownText(view, task.subject), bold: true }], width);
  const title = wrapped.length > TITLE_ROWS ? [...wrapped.slice(0, TITLE_ROWS - 1), fitPieces(wrapped.slice(TITLE_ROWS - 1).flatMap((row) => [{ text: " " }, ...row]).slice(1), width, g.ellipsis)] : wrapped;
  const state: Piece[] = [
    { text: mark.text, color: mark.color },
    { text: ` ${group}` },
    ...(task.isFinal ? [muted(` ${g.dot} final`)] : []),
    ...(task.owner === "" ? [] : [muted(` ${g.dot} ${shownText(view, oneLine(task.owner))}`)]),
  ];
  const head = [...title.map((row) => Line(kit, row)), Line(kit, fitPieces(state, width, g.ellipsis))];
  const why = wrapPieces([muted(shownText(view, oneLine(task.blockedReason)))], width).map((row): Unit => ({ element: Line(kit, row), rows: 1 }));
  const ledger = task.isFinal ? (await host.state.ledger.get()).value : undefined;
  const brief = briefUnits(view, task, PAGE);
  const units = spaced(view, [
    task.blockedReason === "" ? [] : why,
    task.isFinal ? verdictUnits(view, task, list, ledger) : [],
    linkUnits(host, view, "Waits for", task.blockedBy, task, tasks),
    linkUnits(host, view, "Unlocks", task.blocks, task, tasks),
    brief.length === 0 ? [] : [{ element: Section(view, "Brief"), rows: 1 }, ...brief],
  ]);
  const order = orderOf(tasks);
  const at = order.indexOf(task.id);
  const keys = Keys(
    view,
    "page-keys",
    [
      { hotkey: BACK, label: "Back", work: () => close(host, task.id, tasks) },
      { hotkey: KEYS.next, label: "Next", work: () => stepTo(host, view, task.id, tasks, 1), isOff: at >= order.length - 1 },
      { hotkey: KEYS.prev, label: "Previous", short: "Prev", work: () => stepTo(host, view, task.id, tasks, -1), isOff: at <= 0 },
    ],
    [`${at + 1} of ${order.length}`],
  );
  return Page(view, { key: PAGE, head: [...head, ...blanks(view, view.rows > ROOMY_ROWS ? 1 : 0)], units, keys: [keys] });
}

/** Keeps the selection on screen; only a list too long for the pane reaches this. */
export function scroll(host: Host, e: Input<"ui.scroll">): boolean {
  if (laid === undefined || opened !== undefined) return false;
  const { ids, itemOf, stopFrom, last } = laid;
  const at = cursor === undefined ? -1 : ids.indexOf(cursor);
  const isPage = Math.abs(e.by) === e.bodyRows;
  const isEnd = !isPage && Math.abs(e.by) === e.contentRows;
  const step = isPage ? Math.max(1, e.bodyRows - 1) : 1;
  const to = isEnd ? (e.by > 0 ? ids.length - 1 : 0) : clamp((at < 0 && e.by > 0 ? -1 : Math.max(at, 0)) + Math.sign(e.by) * step, 0, ids.length - 1);
  cursor = ids[to];
  if (cursor === undefined) return true;
  resetOffset(PREVIEW);
  const item = itemOf(cursor);
  // Up to the group's label when it is the row above, so the top of the list shows its heading.
  if (item <= first) first = Math.max(0, item - 1);
  while (item >= stopFrom(first) && first < last) first += 1;
  host.ui.invalidate();
  refocus(host, rowKey(cursor), "tasks");
  return true;
}

export const view: TabView = async (host, view) => {
  const snapshot = (await host.state.tasks.get()).value;
  if (snapshot === undefined) return [noticeRow(view, { kind: "loading" }, WORDS)];
  if (snapshot.error !== null) return [noticeRow(view, { kind: "error", reason: snapshot.error }, WORDS)];
  const { tasks } = snapshot;
  if (tasks.length === 0) {
    laid = undefined;
    if (!snapshot.hasTools) return [view.kit.Text({ color: TONE_KEYS.warn, wrap: "wrap", children: [TASK_TOOLS_OFF] })];
    return [noticeRow(view, { kind: "empty" }, WORDS), view.kit.Text({ color: TONE_KEYS.muted, dimColor: true, wrap: "wrap", children: [EMPTY_HINT] })];
  }
  const shown = tasks.find((task) => task.id === opened);
  if (shown !== undefined) {
    laid = undefined;
    return page(host, view, shown, tasks, snapshot.list);
  }
  opened = undefined;
  // Only a running task draws its agent, so a list with none running never redraws for one.
  const lanes = tasks.some((task) => task.status === "in_progress") ? await lanesOf(host) : [];
  return list(host, view, tasks, snapshot.isCleared, lanes);
};

/** Notes the row that takes the ring, and aims the scroll keys at the open page. */
export function focus(host: Host, e: Input<"ui.focus">): void {
  aimKeys(opened === undefined ? undefined : PAGE);
  const isFold = e.element?.startsWith(FOLD) === true;
  if (e.element === undefined || !(isFold || e.element.startsWith(ROW))) return;
  const id = isFold ? e.element : e.element.slice(ROW.length);
  if (id === cursor) return;
  cursor = id;
  resetOffset(PREVIEW);
  host.ui.invalidate();
}
