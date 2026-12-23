import type { CommandRunResult, RenderElement, Space, Timer, UiPressArgument } from "claude-code";
import type { Platform } from "../src/core/path.ts";
import { latestByType } from "../src/core/evidence.ts";
import { displayWidth, type Glyphs, glyphs, usableColumns } from "../src/core/ui-kit.ts";
import { notice, ON_SURFACE, type Piece, piecesWidth, TONE_KEYS, type ViewState, type WidthTier, widthTier } from "../src/core/visual.ts";
import { reconcile } from "./agents-tracker.ts";
import type { Features, Input } from "./dispatch.ts";
import * as doctorChecks from "./doctor.ts";
import { type Host, isSpoken, reason, resolvedSession, sessionOf, type State, update } from "./host.ts";
import * as mascots from "./mascot-player.ts";
import { commitLayout, committedLayout, hasOverflow, type Layout, newLayout, scrollAt, scrollKeyed } from "./regions.ts";
import type { Subcommand } from "./omca-router.ts";
import * as agents from "./tabs/agents.ts";
import * as doctor from "./tabs/doctor.ts";
import * as evidence from "./tabs/evidence.ts";
import * as notepad from "./tabs/notepad.ts";
import * as stats from "./tabs/stats.ts";
import * as tasks from "./tabs/tasks.ts";
import { sync as syncTasks } from "./task-list.ts";
import { GUTTER } from "./regions.ts";
import { isDrawable, isRemote, type Kit, kitOf, Line, ROW_GAP, rowsAtLeast, sizeOf } from "./ui.ts";

export const PANE = "omca";
// The clocks and traces of the Agents and Tasks tabs tick each second, only while a terminal draws them: on Desktop every
// state write already redraws every site. Files are read again every second tick.
const TICK_MS = 1000;
const READ_EVERY = 2;
// An inline pane gets about a third of the window less two rows (11 body rows at 40 terminal
// rows, 8 at 30, measured) and follows its content's height below that, so every inline
// drawing is at least that tall: sized from the viewport first, then to what the pane got.
// A drawing that changes height moves the focus ring, which the engine keeps by position.
const INLINE_ROWS = 12;
const MIN_INLINE_ROWS = 7;
// A dock opened at 100 columns in a 120-column terminal left the transcript 24 columns.
const DOCK_SHARE = 0.45;
const DOCK_MIN_COLUMNS = 56;
const DOCK_MAX_COLUMNS = 96;
const DOCK_WIDE_MAX_COLUMNS = 120;
const DOCK_TRANSCRIPT_COLUMNS = 100;
// Below this many body rows the line under the tab bar and the blank row after it go to the tab.
const RULE_MIN_ROWS = 20;

type Pane = State["pane"];
type Tab = Pane["tab"];
export type Press = (work: (press: UiPressArgument) => unknown) => (press: UiPressArgument) => Promise<void>;
export type View = {
  kit: Kit;
  g: Glyphs;
  isAscii: boolean;
  /** A screen reader reads the terminal: no bars, mascots or ticking clocks, and what they would show in words. */
  isSpoken: boolean;
  width: number;
  tier: WidthTier;
  rows: number;
  isInline: boolean;
  home: string;
  platform: Platform;
  now: number;
  press: Press;
  layout: Layout;
  viewing: string | undefined;
};
export type TabView = (host: Host, view: View) => Promise<readonly RenderElement[]>;

const TABS: readonly (readonly [Tab, string])[] = [
  ["agents", "Agents"],
  ["tasks", "Tasks"],
  ["evidence", "Evidence"],
  ["notepad", "Notes"],
  ["stats", "Stats"],
  ["doctor", "Doctor"],
];

// Resolved at call time: the tab modules import this one, so whichever loads first would
// otherwise read the other's exports before they exist.
function viewOf(tab: Tab): TabView {
  switch (tab) {
    case "agents":
      return agents.view;
    case "tasks":
      return tasks.view;
    case "evidence":
      return evidence.view;
    case "notepad":
      return notepad.view;
    case "stats":
      return stats.view;
    case "doctor":
      return doctor.view;
  }
}

let timer: Timer | undefined;
let isOpen = false;
// The 1 s tick and the mascots rest while the session is idle or the terminal window is blurred.
let isIdle = false;
let isBlurred = false;
let isTicking = false;
let ticks = 0;
let now = 0;
let inlineRows = INLINE_ROWS;
let viewportRows = 0;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export function patchPane(host: Host, change: (pane: Pane) => Pane): Promise<void> {
  return update(host.state.pane, (pane) =>
    change(
      pane ?? {
        tab: "agents",
        notepad: null,
        errors: { notepad: null },
        readAt: 0,
      },
    ),
  );
}

async function refresh(host: Host, tab?: Tab): Promise<void> {
  const root = await host.session.root();
  if ((await host.state.pane.get()).value === undefined) notepad.reset();
  const [, pad] = await Promise.all([evidence.sync(host, root), notepad.read(host, root), syncTasks(host)]);
  if (tab === undefined && pad === undefined) return;
  const readAt = await host.clock.now();
  await patchPane(host, (pane) => ({
    ...pane,
    ...(tab === undefined ? {} : { tab }),
    ...(pad === undefined ? {} : { notepad: pad.notepad }),
    ...(pad === undefined ? {} : { errors: { notepad: pad.error } }),
    readAt,
  }));
}

async function tick(host: Host): Promise<void> {
  now = await host.clock.now();
  ticks += 1;
  if (ticks % READ_EVERY === 0) {
    await reconcile(host, await host.agent.list(), now);
    await refresh(host);
    await mascots.ensure(host);
  }
  const [pane, rows] = await Promise.all([host.state.pane.get(), host.state.agents.get()]);
  const isRunning = Object.values(rows.value ?? {}).some((row) => row.status === "running");
  if (!isRunning || (pane.value?.tab !== "agents" && pane.value?.tab !== "tasks")) return;
  // A clock that redraws each second makes a screen reader start over each second.
  if (!(await isSpoken(host)) && (await host.session.surfaces()).includes("terminal")) host.ui.invalidate();
}

export const isPaused = (): boolean => isIdle || isBlurred;

// A plugin load starts idle without an event, so the values are read where the pane can first be drawn.
async function readPause(host: Host): Promise<void> {
  try {
    isIdle = (await host.session.info()).state?.status === "idle";
  } catch (error) {
    host.log(`omca pane could not read the session state: ${reason(error)}`);
  }
  try {
    isBlurred = (await host.engine.focus()).value === "blurred";
  } catch (error) {
    host.log(`omca pane could not read the window focus: ${reason(error)}`);
  }
}

async function follow(host: Host, change: () => void): Promise<void> {
  const wasPaused = isPaused();
  change();
  if (!isOpen || isPaused() === wasPaused) return;
  if (isPaused()) {
    stop();
    return;
  }
  await refresh(host);
  await start(host);
}

async function start(host: Host): Promise<void> {
  if (isPaused()) return;
  timer ??= host.clock.every(TICK_MS, async () => {
    if (isTicking) return;
    isTicking = true;
    try {
      await tick(host);
    } catch (error) {
      host.log(`omca pane refresh failed: ${reason(error)}`);
    } finally {
      isTicking = false;
    }
  });
  await mascots.ensure(host);
}

function stop(): void {
  timer?.cancel();
  timer = undefined;
  ticks = 0;
  mascots.stop();
}

const dockColumns = (terminal: number): number =>
  Math.max(clamp(Math.round(terminal * DOCK_SHARE), DOCK_MIN_COLUMNS, DOCK_MAX_COLUMNS), Math.min(DOCK_WIDE_MAX_COLUMNS, terminal - DOCK_TRANSCRIPT_COLUMNS));

// Narrower than this the engine seats no dock, and the rows left above the prompt are too few to work in.
const DOCK_FROM_COLUMNS = 110;

/**
 * The whole window for the `full` argument, and on a terminal too narrow to dock in the fullscreen
 * layout; elsewhere the engine seats the pane inline and its props say so.
 */
const seatOf = (isFull: boolean, { isFullscreen, columns }: Input<"command.run">["presentation"]): { placement?: "full" } =>
  isFull || (isFullscreen && columns < DOCK_FROM_COLUMNS) ? { placement: "full" } : {};

export async function open(host: Host, e: Input<"command.run">, tab: Tab, isFull = false): Promise<CommandRunResult> {
  await sessionOf(host);
  now = await host.clock.now();
  await refresh(host, tab);
  await readPause(host);
  const columns = dockColumns(e.presentation.columns);
  // The first drawing must already know whether the person prefers reduced motion.
  await mascots.ensure(host);
  const opened = await host.ui.open({ id: PANE, title: "OMCA", focus: true, closeOnEscape: true, backgroundColor: "transparent", rows: INLINE_ROWS, columns, ...seatOf(isFull, e.presentation) });
  isOpen = true;
  await start(host);
  if (opened.isPlaced) return {};
  if (opened.reason.startsWith("no-surface")) {
    return { text: "No surface is attached to this session, as under claude -p, so the OMCA pane is not drawn. Run /omca in a terminal or the Desktop app." };
  }
  return { text: `The OMCA pane is open but not drawn yet: ${opened.reason}` };
}

export const command: Subcommand = (host, e, _args, isFull) => open(host, e, "agents", isFull);

export function noticeRow(
  view: View,
  state: Exclude<ViewState<unknown>, { kind: "populated" }>,
  words: { loading: string; empty: string },
): RenderElement {
  const { text, color, isDim } = notice(state, words, view.g, view.width);
  return view.kit.Text({ color, ...(isDim ? { dimColor: true } : {}), children: [text] });
}

export function keyButton(view: View, hotkey: string, label: string, work: () => unknown, isOff = false): RenderElement {
  return view.kit.Button({
    key: hotkey,
    hotkey,
    label,
    plain: true,
    ...(isOff ? { dimColor: true } : {}),
    onPress: view.press(work),
  });
}

/** A row of Buttons wraps on a remote surface, whose native buttons are wider than the cells counted for them. */
export const buttonRow = (view: View): { flexWrap?: "wrap"; rowGap?: Space } => (isRemote(view.kit) ? { flexWrap: "wrap", rowGap: ROW_GAP } : {});

export const blanks = (view: View, count: number): RenderElement[] =>
  Array.from({ length: Math.max(0, count) }, () => view.kit.Text({ children: [" "] }));

/** Items in rows no wider than `width`, `gap` cells between neighbours; an item wider than the width has a row of its own. */
export function wrapAt<T>(items: readonly T[], width: number, gap: number, cellsOf: (item: T) => number): T[][] {
  const rows: T[][] = [];
  let used = 0;
  for (const item of items) {
    const cells = cellsOf(item);
    const row = rows.at(-1);
    if (row !== undefined && used + gap + cells <= width) {
      row.push(item);
      used += gap + cells;
    } else {
      rows.push([item]);
      used = cells;
    }
  }
  return rows;
}

// `$.ui.focus` lands on the next drawing, so the focus is sent after the invalidate it follows.
export function refocus(host: Host, key: string, tab: Tab): void {
  host.clock.after(0, async () => {
    try {
      host.ui.invalidate();
      const { deny } = await host.ui.focus({ requestId: PANE, key });
      if (deny !== undefined) host.log(`omca ${tab} could not focus ${key}: ${deny}`);
    } catch (error) {
      host.log(`omca ${tab} could not focus ${key}: ${reason(error)}`);
    }
  });
}

/** A remote surface hands the pane its hotkeys only while a pane element holds the focus, which a press that swaps the view drops. */
export function refocusRemote(host: Host, view: View, key: string, tab: Tab): void {
  if (isRemote(view.kit)) refocus(host, key, tab);
}

async function selectTab(host: Host, tab: Tab): Promise<void> {
  await patchPane(host, (pane) => (pane.tab === tab ? pane : { ...pane, tab }));
  // These two read more than a tick should, so they read as their tab is shown.
  if (tab === "stats") await stats.load(host);
  if (tab === "doctor" && (await host.state.doctor.get()).value === undefined) await doctorChecks.run(host);
}

// Desktop's scrollbar takes two cells from the tab bar whenever the body is taller than the pane.
const SCROLLBAR_CELLS = 2;

type TabCell = { id: Tab; hotkey: string; label: string; badge: Piece | undefined };

const muted = (text: string): Piece => ({ text, color: TONE_KEYS.muted });

// What each tab would say if it were open: the agents at work, the plan's progress, the checks and the setup that fail now.
async function badgesOf(host: Host, g: Glyphs): Promise<Partial<Record<Tab, Piece>>> {
  const [agentRows, list, ledger, setup] = await Promise.all([host.state.agents.get(), host.state.tasks.get(), host.state.ledger.get(), host.state.doctor.get()]);
  const working = Object.values(agentRows.value ?? {}).filter((row) => row.status === "running").length;
  const progress = tasks.progressOf(list.value?.tasks ?? []);
  const failing = latestByType(ledger.value?.entries ?? []).filter((latest) => !latest.isPassing).length;
  const broken = (setup.value?.checks ?? []).filter((check) => check.level === "fail").length;
  // A Nerd Font icon can run into the cell after it, so there a space parts it from its count.
  const counted = (glyph: string, count: number) => `${glyph}${g.tier === "nerd" ? " " : ""}${count}`;
  return {
    ...(working > 0 ? { agents: { text: counted(g.running, working), color: TONE_KEYS.active } } : {}),
    ...(progress === undefined ? {} : { tasks: muted(`${progress.done}/${progress.total}`) }),
    ...(failing > 0 ? { evidence: { text: counted(g.cross, failing), color: TONE_KEYS.fail } } : {}),
    ...(broken > 0 ? { doctor: { text: counted(g.cross, broken), color: TONE_KEYS.fail } } : {}),
  };
}

type TabLook = { gap: number; hasKeys: boolean; isShort: boolean; isBare?: boolean };

const TAB_LOOKS: readonly TabLook[] = [
  { gap: 3, hasKeys: true, isShort: false },
  { gap: 2, hasKeys: true, isShort: false },
  { gap: 2, hasKeys: false, isShort: false },
  { gap: 2, hasKeys: true, isShort: true },
  { gap: 1, hasKeys: false, isShort: true },
  { gap: 1, hasKeys: false, isShort: true, isBare: true },
];

const tabName = ({ id, label }: TabCell, active: Tab, { isShort }: TabLook): string => (isShort && id !== active ? label.slice(0, 1) : label);

// A remote surface draws the hotkey and a colon before every label, in every look.
const remoteLabel = (cell: TabCell, active: Tab, look: TabLook): string => `${tabName(cell, active, look)}${cell.badge === undefined || look.isBare ? "" : ` ${cell.badge.text}`}`;

function tabPieces(cell: TabCell, active: Tab, look: TabLook): Piece[] {
  const { id, hotkey, badge } = cell;
  const { hasKeys, isBare } = look;
  const isActive = id === active;
  const text = tabName(cell, active, look);
  return [
    ...(hasKeys ? [{ text: `${hotkey} `, color: isActive ? TONE_KEYS.info : TONE_KEYS.muted }] : []),
    isActive ? { text, color: ON_SURFACE, bold: true as const } : muted(text),
    ...(badge === undefined || isBare ? [] : [{ text: " " }, badge]),
  ];
}

/**
 * The tabs in one row, each a card whose focus bar takes the column before it, and under them a line that
 * thickens beneath the open one. The look with the most room that fits is drawn; every tab keeps its place.
 */
function tabBar(kit: Kit, g: Glyphs, width: number, active: Tab, cells: readonly TabCell[], hasRule: boolean, press: (cell: TabCell) => (e: UiPressArgument) => Promise<void>): RenderElement[] {
  const drawn = (look: TabLook) => cells.map((cell) => tabPieces(cell, active, look));
  const cellsOf = (look: TabLook) => (isRemote(kit) ? cells.map((cell) => displayWidth(`${cell.hotkey}: ${remoteLabel(cell, active, look)}`)) : drawn(look).map(piecesWidth));
  const across = (look: TabLook) => cellsOf(look).reduce((sum, one) => sum + one, look.gap * (cells.length - 1));
  const look = TAB_LOOKS.find((one) => across(one) <= width) ?? { gap: 1, hasKeys: false, isShort: true, isBare: true };
  const pieces = drawn(look);
  if (isRemote(kit)) {
    const button = (cell: TabCell) =>
      kit.Button({
        key: cell.hotkey,
        hotkey: cell.hotkey,
        label: remoteLabel(cell, active, look),
        plain: true,
        ...(cell.id === active ? {} : { dimColor: true }),
        onPress: press(cell),
      });
    return [kit.Box({ key: "tabs-0", flexDirection: "row", columnGap: look.gap, children: cells.map(button) })];
  }
  const bar = kit.Box({
    key: "tabs-0",
    flexDirection: "row",
    marginLeft: -GUTTER,
    columnGap: look.gap - GUTTER,
    children: cells.map((cell, at) => kit.Button({ key: cell.hotkey, hotkey: cell.hotkey, label: cell.label, onPress: press(cell), children: [kit.Box({ key: `tab-${cell.id}`, children: [Line(kit, pieces[at] ?? [])] })] })),
  });
  if (!hasRule) return [bar];
  const heavy = g.tier === "ascii" ? "=" : "━";
  const line = pieces.flatMap((tab, at): Piece[] => {
    const cellsWide = piecesWidth(tab);
    const isActive = cells[at]?.id === active;
    return [isActive ? { text: heavy.repeat(cellsWide), color: TONE_KEYS.info } : { text: g.rule.repeat(cellsWide), color: TONE_KEYS.rule }, { text: g.rule.repeat(at === pieces.length - 1 ? 0 : look.gap), color: TONE_KEYS.rule }];
  });
  return [bar, Line(kit, [...line, { text: g.rule.repeat(Math.max(0, width - piecesWidth(line))), color: TONE_KEYS.rule }]), kit.Text({ children: [" "] })];
}

function bodyRows(host: Host, e: Input<"ui.render Pane">, isInline: boolean): number {
  const shown = e.props.scroll.bodyRows;
  const rows = e.viewport?.rows ?? 0;
  if (rows !== viewportRows) {
    viewportRows = rows;
    inlineRows = rows > 0 ? clamp(Math.floor(rows / 3) - 2, MIN_INLINE_ROWS, INLINE_ROWS) : INLINE_ROWS;
  } else if (isInline && shown > 0 && shown < inlineRows) {
    inlineRows = shown;
    host.ui.invalidate();
  }
  return isInline ? inlineRows : shown;
}

async function draw(host: Host, e: Input<"ui.render Pane">): Promise<RenderElement> {
  const { home, platform, glyphTier } = resolvedSession();
  const spoken = await isSpoken(host);
  const kit = kitOf(host.ui.resolve(e), e.surface, { tier: glyphTier, isStill: mascots.still(), isBare: spoken });
  const { Box, Text } = kit;
  // A remote surface scrolls the whole tree itself and draws its own focus, so its drawings need no gutter and leave the terminal's windows as they are.
  const isTerminal = !isRemote(kit);
  const gutter = isTerminal ? GUTTER : 0;
  const width = Math.max(0, usableColumns(e.props.bodyColumns) - gutter);
  const isInline = e.props.placement === "inline";
  const rows = bodyRows(host, e, isInline);
  const pane = await host.state.pane.get();
  const g = glyphs(glyphTier);
  const isAscii = g.tier === "ascii";
  const active = pane.value?.tab ?? "agents";
  const press: Press = (work) => async (pressed) => {
    try {
      await work(pressed);
    } catch (error) {
      host.log(`omca pane action failed: ${reason(error)}`);
    }
  };
  const badges = await badgesOf(host, g);
  const cells = TABS.map(([id, label], index): TabCell => ({ id, hotkey: String(index + 1), label, badge: badges[id] }));
  const hasRule = isTerminal && rows >= RULE_MIN_ROWS;
  const tabs = tabBar(kit, g, width - (isTerminal ? 0 : SCROLLBAR_CELLS), active, cells, hasRule, (cell) =>
    press(async () => {
      await selectTab(host, cell.id);
      if (!isTerminal) refocus(host, cell.hotkey, cell.id);
    }),
  );
  const chrome = tabs.length;
  const tier = widthTier(e.props.bodyColumns);
  const layout = newLayout(chrome, e.props.scroll.offset, gutter);
  const view: View = { kit, g, isAscii, isSpoken: spoken, width, tier, rows: Math.max(0, rows - chrome), isInline, home, platform, now, press, layout, viewing: e.props.view.agentId };
  let body: readonly RenderElement[];
  try {
    body = await viewOf(active)(host, view);
  } catch (error) {
    host.log(`omca ${active} tab failed: ${reason(error)}`);
    body = [Text({ color: TONE_KEYS.fail, children: [`${g.cross} The ${active} tab failed: ${reason(error)}`] })];
  }
  if (!isTerminal) return remoteTree(host, kit, { width, above: tabs, body, label: `${active} tab`, cross: g.cross, surface: e.surface });
  const drawnRows = [...tabs, ...body].reduce((sum, child) => sum + rowsAtLeast(child), 0);
  // The engine raises the wheel only over a tree taller than the body, so a tab that fits but holds
  // a region with more to show gets rows past the body, and those rows never scroll the pane.
  const isPadded = hasOverflow(layout) && drawnRows <= rows;
  if (isPadded) body = [...body, ...blanks(view, rows + 1 - drawnRows)];
  commitLayout(PANE, { ...layout, isPadded, treeRows: isPadded ? rows + 1 : drawnRows });
  return Box({ flexDirection: "column", width: width + gutter, paddingLeft: gutter, ...(isInline ? { minHeight: rows } : {}), children: [...tabs, ...body] });
}

// A remote surface refuses a tree past its size cap whole, which would leave the pane blank. The
// largest elements go first, so the small ones a view steers by (its header, Find field and keys) stay.
function remoteTree(
  host: Host,
  kit: Kit,
  { width, above, body, label, cross, surface }: { width: number; above: readonly RenderElement[]; body: readonly RenderElement[]; label: string; cross: string; surface: string },
): RenderElement {
  const { Box, Text } = kit;
  const tree = Box({ flexDirection: "column", width, children: [...above, ...body] });
  const size = sizeOf(tree);
  if (isDrawable(size)) return tree;
  host.log(`omca ${label} is too large for ${surface}: ${size.nodes} nodes, ${size.chars} characters`);
  const notice = `${cross} This view is more than Claude Desktop draws at once. Narrow it with Find where the tab has one, or read it in a terminal.`;
  const noticeText = Text({ color: TONE_KEYS.warn, wrap: "wrap", children: [notice] });
  // A tree's nodes and characters are its frame's plus each child's, so each element is measured once.
  const frame = sizeOf(Box({ flexDirection: "column", width, children: [...above, noticeText] }));
  const kept = body.map((element) => ({ element, size: sizeOf(element) }));
  const total = { nodes: frame.nodes, chars: frame.chars };
  for (const { size: part } of kept) {
    total.nodes += part.nodes;
    total.chars += part.chars;
  }
  const depth = () => Math.max(frame.depth, 1 + Math.max(0, ...kept.map(({ size: part }) => part.depth)));
  while (kept.length > 0 && !isDrawable({ ...total, depth: depth() })) {
    const largest = kept.reduce((most, each, at) => (each.size.nodes > (kept[most]?.size.nodes ?? 0) ? at : most), 0);
    const [gone] = kept.splice(largest, 1);
    if (gone !== undefined) {
      total.nodes -= gone.size.nodes;
      total.chars -= gone.size.chars;
    }
  }
  return Box({ flexDirection: "column", width, children: [...above, noticeText, ...kept.map(({ element }) => element)] });
}

export const pane: Features = {
  "session.start": {
    async post(host) {
      await host.command.register({
        name: "omca",
        description: "Open the OMCA pane: agents, tasks, evidence, notes, stats and doctor; full takes the whole window",
        argumentHint: "[full] [stats|doctor]",
        immediate: true,
      });
      await sessionOf(host);
      await readPause(host);
      if ((await host.ui.panes()).some((open) => open.id === PANE)) {
        isOpen = true;
        await start(host);
      }
      return undefined;
    },
  },
  "session.state": {
    async post(host, e) {
      await follow(host, () => {
        isIdle = e.status === "idle";
      });
      return undefined;
    },
  },
  "state.set engine.focus": {
    async post(host, e) {
      await follow(host, () => {
        isBlurred = e.value === "blurred";
      });
      return undefined;
    },
  },
  "turn.complete": {
    async post(host) {
      if (!isOpen) return undefined;
      await refresh(host);
      if ((await host.state.pane.get()).value?.tab === "stats") await stats.load(host);
      return undefined;
    },
  },
  "ui.close": {
    pre(_host, e) {
      if (e.id === PANE) {
        isOpen = false;
        stop();
        tasks.reset();
      }
      return undefined;
    },
  },
  "ui.focus": {
    async pre(host, e) {
      if (e.component !== "Pane" || e.requestId !== PANE) return undefined;
      const tab = (await host.state.pane.get()).value?.tab;
      if (tab === "agents") agents.focus(host, e);
      if (tab === "tasks") tasks.focus(host, e);
      if (tab === "evidence") evidence.focus(host, e);
      if (tab === "notepad") notepad.focus(host, e);
      return undefined;
    },
  },
  "ui.scroll": {
    async pre(host, e) {
      if (e.requestId !== PANE) return undefined;
      // A remote surface has already moved its own scroll container and sends no pointer; any other
      // answer than the engine's own snaps the pane back.
      if (!(await host.session.surfaces()).includes("terminal")) return undefined;
      if (e.origin.kind !== "person") return undefined;
      const layout = committedLayout(PANE);
      // The wheel moves only what is under it. Over nothing, the engine gets the tick only while the
      // tree has rows past the body besides the one that brings the wheel here.
      if (e.pointer !== undefined) {
        if (await scrollAt(layout, e.pointer, e.by)) {
          host.ui.invalidate();
          return { answer: {} };
        }
        return Math.max(layout.treeRows, e.contentRows) > e.bodyRows + 1 ? undefined : { answer: {} };
      }
      const tab = (await host.state.pane.get()).value?.tab;
      if (tab === "agents" && agents.scroll(host, e)) return { answer: {} };
      if (tab === "tasks" && tasks.scroll(host, e)) return { answer: {} };
      if (tab === "notepad" && notepad.scroll(host, e)) return { answer: {} };
      if (tab === "evidence") return evidence.scroll(host, e) ? { answer: {} } : undefined;
      // A key no tab took moves a region: a page key asks for `bodyRows`, Home and End for `contentRows`.
      const step = Math.abs(e.by) === e.bodyRows ? "page" : Math.abs(e.by) === e.contentRows ? "end" : "row";
      if (scrollKeyed(PANE, e.by, step)) {
        host.ui.invalidate();
        return { answer: {} };
      }
      return layout.isPadded ? { answer: {} } : undefined;
    },
  },
  "ui.render Pane": {
    async pre(host, e) {
      if (e.requestId !== PANE) return undefined;
      return { answer: await draw(host, e) };
    },
  },
};
