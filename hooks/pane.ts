import type { CommandRunResult, RenderElement, Space, Timer } from "claude-code";
import type { Platform } from "../src/core/path.ts";
import { COLUMN_GAP, displayWidth, fitEnd, type Glyphs, glyphs, padEnd, usableColumns } from "../src/core/ui-kit.ts";
import { notice, TONE_KEYS, type ViewState, type WidthTier, widthTier } from "../src/core/visual.ts";
import { reconcile } from "./agents-tracker.ts";
import type { Features, Input } from "./dispatch.ts";
import { type Host, reason, resolvedSession, sessionOf, type State, update } from "./host.ts";
import * as mascots from "./mascot-player.ts";
import { commitLayout, committedLayout, hasOverflow, type Layout, newLayout, scrollAt, scrollKeyed } from "./regions.ts";
import type { Subcommand } from "./omca-router.ts";
import * as agents from "./tabs/agents.ts";
import * as doctor from "./tabs/doctor.ts";
import * as evidence from "./tabs/evidence.ts";
import * as notepad from "./tabs/notepad.ts";
import * as stats from "./tabs/stats.ts";
import { isDrawable, isRemote, type Kit, kitOf, ROW_GAP, Rule, rowsAtLeast, sizeOf } from "./ui.ts";

export const PANE = "omca";
// The Agents tab's elapsed clocks tick each second, only while a terminal draws them: on Desktop every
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
// Below this many body rows a dock gives the rule under the tab bar to the tab.
const RULE_MIN_ROWS = 30;

type Pane = State["pane"];
type Tab = Pane["tab"];
export type Press = (work: () => unknown) => () => Promise<void>;
export type View = {
  kit: Kit;
  g: Glyphs;
  isAscii: boolean;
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
  ["evidence", "Evidence"],
  ["notepad", "Notepad"],
];

// Reached by `/omca stats` and `/omca doctor`; the bar names the one shown after the tabs.
const PAGES: Readonly<Partial<Record<Tab, string>>> = { stats: "Stats", doctor: "Doctor" };

// Resolved at call time: the tab modules import this one, so whichever loads first would
// otherwise read the other's exports before they exist.
function viewOf(tab: Tab): TabView {
  switch (tab) {
    case "agents":
      return agents.view;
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
// The tabs whose trees the engine scrolls with no cue of its own, and the height the engine last
// reported for the tree drawn as `shape`; ui.scroll carries it, the render event does not.
const CUED: readonly Tab[] = ["notepad", "stats"];
let drawnShape = "";
let measured: { shape: string; rows: number } | undefined;

// A tree's content as data: closures and the press handles the runtime stamps change every draw.
const shapeOf = (children: readonly RenderElement[]): string =>
  JSON.stringify(children, (key, value: unknown) => (key === "press" || typeof value === "function" ? undefined : value));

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
  const [, pad] = await Promise.all([evidence.sync(host, root), notepad.read(host, root)]);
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
  if (pane.value?.tab !== "agents" || !isRunning) return;
  if ((await host.session.surfaces()).includes("terminal")) host.ui.invalidate();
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

export const dockColumns = (terminal: number): number =>
  Math.max(clamp(Math.round(terminal * DOCK_SHARE), DOCK_MIN_COLUMNS, DOCK_MAX_COLUMNS), Math.min(DOCK_WIDE_MAX_COLUMNS, terminal - DOCK_TRANSCRIPT_COLUMNS));

export const INLINE_REQUEST_ROWS = INLINE_ROWS;

/** The seat the `full` argument asks for: the whole window in the fullscreen layout; elsewhere the engine seats the pane inline and its props say so. */
export const seatOf = (isFull: boolean): { placement?: "full" } => (isFull ? { placement: "full" } : {});

export async function open(host: Host, e: Input<"command.run">, tab: Tab, isFull = false): Promise<CommandRunResult> {
  await sessionOf(host);
  now = await host.clock.now();
  await refresh(host, tab);
  await readPause(host);
  const columns = dockColumns(e.presentation.columns);
  // The first drawing must already know whether the person prefers reduced motion.
  await mascots.ensure(host);
  const opened = await host.ui.open({ id: PANE, title: "OMCA", focus: true, closeOnEscape: true, backgroundColor: "transparent", rows: INLINE_ROWS, columns, ...seatOf(isFull) });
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

export const rule = (view: View): RenderElement => Rule(view.kit, view.width, view.g, view.isAscii);

/** A row of Buttons wraps on a remote surface, whose native buttons are wider than the cells counted for them. */
export const buttonRow = (view: View): { flexWrap?: "wrap"; rowGap?: Space } => (isRemote(view.kit) ? { flexWrap: "wrap", rowGap: ROW_GAP } : {});

/** A dim line of `width` cells, a blank row when the text is empty. */
export const edge = (view: View, text: string, width = view.width): RenderElement =>
  view.kit.Text({ dimColor: true, children: [text === "" ? " " : fitEnd(text, width, view.g.ellipsis)] });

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

const selectTab = (host: Host, tab: Tab): Promise<void> => patchPane(host, (pane) => (pane.tab === tab ? pane : { ...pane, tab }));

// Desktop's scrollbar takes two cells from the tab bar whenever the body is taller than the pane.
const SCROLLBAR_CELLS = 2;

type TabCell = readonly [Tab, string, string];

// One row: the full labels when they fit, else only the active tab keeps its label and the rest shrink to their initial, which no two tabs share.
function tabBar(width: number, active: Tab): { gap: number; cells: TabCell[]; page: string | undefined } {
  const page = PAGES[active];
  const full = TABS.map(([id, label], index): TabCell => [id, label, String(index + 1)]);
  const across = (cells: readonly TabCell[], gap: number) =>
    cells.reduce((sum, [, label, key]) => sum + displayWidth(`${key}: ${label}`), 0) + gap * (cells.length - 1 + (page === undefined ? 0 : 1)) + displayWidth(page ?? "");
  const gap = [COLUMN_GAP, 1].find((candidate) => across(full, candidate) <= width);
  if (gap !== undefined) return { gap, cells: full, page };
  const cells = full.map(([id, label, key]): TabCell => [id, id === active ? label : label.charAt(0), key]);
  return { gap: across(cells, COLUMN_GAP) <= width ? COLUMN_GAP : 1, cells, page };
}

export function bodyRows(host: Host, e: Input<"ui.render Pane">, isInline: boolean): number {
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
  const kit = kitOf(host.ui.resolve(e), e.surface, { tier: glyphTier, isStill: mascots.still() });
  const { Box, Text, Button } = kit;
  const width = usableColumns(e.props.bodyColumns);
  const isInline = e.props.placement === "inline";
  const rows = bodyRows(host, e, isInline);
  const pane = await host.state.pane.get();
  const g = glyphs(glyphTier);
  const isAscii = g.tier === "ascii";
  const active = pane.value?.tab ?? "agents";
  const press: Press = (work) => async () => {
    try {
      await work();
    } catch (error) {
      host.log(`omca pane action failed: ${reason(error)}`);
    }
  };
  const bar = tabBar(width - (isRemote(kit) ? SCROLLBAR_CELLS : 0), active);
  const tabs = [
    Box({
      key: "tabs-0",
      flexDirection: "row",
      columnGap: bar.gap,
      children: [
        ...bar.cells.map(([id, label, key]) =>
          Button({
            key,
            hotkey: key,
            label,
            plain: true,
            ...(id === active ? {} : { dimColor: true }),
            onPress: press(async () => {
              await selectTab(host, id);
              if (isRemote(kit)) refocus(host, key, id);
            }),
          }),
        ),
        ...(bar.page === undefined ? [] : [Text({ bold: true, children: [bar.page] })]),
      ],
    }),
  ];
  const hasRule = !isInline && rows >= RULE_MIN_ROWS;
  const chrome = tabs.length + (hasRule ? 1 : 0);
  const tier = widthTier(e.props.bodyColumns);
  const layout = newLayout(chrome, e.props.scroll.offset);
  const view: View = { kit, g, isAscii, width, tier, rows: Math.max(0, rows - chrome), isInline, home, platform, now, press, layout, viewing: e.props.view.agentId };
  // A remote surface scrolls the whole tree itself, so its drawings leave the terminal's windows as they are.
  const isTerminal = !isRemote(kit);
  let body: readonly RenderElement[];
  try {
    body = await viewOf(active)(host, view);
  } catch (error) {
    host.log(`omca ${active} tab failed: ${reason(error)}`);
    body = [Text({ color: TONE_KEYS.fail, children: [`${g.cross} The ${active} tab failed: ${reason(error)}`] })];
  }
  if (!isTerminal) {
    const above = [...tabs, ...(hasRule ? [rule(view)] : [])];
    return remoteTree(host, kit, { width, above, body, label: `${active} tab`, cross: g.cross, surface: e.surface });
  }
  const drawnRows = [...tabs, ...body].reduce((sum, child) => sum + rowsAtLeast(child), hasRule ? 1 : 0);
  // The engine raises the wheel only over a tree taller than the body, so a tab that fits but holds
  // a region with more to show gets rows past the body, and those rows never scroll the pane.
  const isPadded = hasOverflow(layout) && drawnRows <= rows;
  if (isPadded) body = [...body, ...blanks(view, rows + 1 - drawnRows)];
  commitLayout(PANE, { ...layout, isPadded, treeRows: isPadded ? rows + 1 : drawnRows });
  const children = [...tabs, ...(hasRule ? [rule(view)] : []), ...body];
  drawnShape = CUED.includes(active) && !isPadded ? shapeOf(children) : "";
  const cues =
    drawnShape === ""
      ? []
      : [lessCue(view, e.props.scroll.offset), moreCue(view, e.props.scroll, isInline ? rows : 0, children)].filter((cue) => cue !== undefined);
  return Box({ flexDirection: "column", width, ...(isInline ? { minHeight: rows } : {}), children: [...children, ...cues] });
}

// A remote surface refuses a tree past its size cap whole, which would leave the pane blank. The
// largest elements go first, so the small ones a view steers by (its header, Find field and keys) stay.
export function remoteTree(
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

// Drawn over the window's first row once the engine has scrolled past the tree's top.
function lessCue({ g, width, kit }: View, offset: number): RenderElement | undefined {
  if (offset <= 0) return undefined;
  const text = fitEnd(`  ${g.up} more`, width, g.ellipsis);
  return kit.Box({
    key: "less-cue",
    position: "absolute",
    top: offset,
    left: 0,
    width,
    children: [kit.Text({ dimColor: true, children: [padEnd(text, width)] })],
  });
}

// Drawn over the window's last row while the tree runs past it: the engine's exact height once a
// scroll has reported it for this very tree, else the fewest rows the tree can take.
function moreCue(
  view: View,
  { offset, bodyRows }: Input<"ui.render Pane">["props"]["scroll"],
  minHeight: number,
  children: readonly RenderElement[],
): RenderElement | undefined {
  const rows =
    measured?.shape === drawnShape
      ? measured.rows
      : Math.max(minHeight, children.reduce((sum, child) => sum + rowsAtLeast(child), 0));
  if (bodyRows <= 0 || offset + bodyRows >= rows) return undefined;
  const { g, width, kit } = view;
  const text = fitEnd(`  ${g.down} more ${g.dot} ${g.up}${g.down} scroll`, width, g.ellipsis);
  return kit.Box({
    key: "more-cue",
    position: "absolute",
    top: offset + bodyRows - 1,
    left: 0,
    width,
    children: [kit.Text({ dimColor: true, children: [padEnd(text, width)] })],
  });
}

export const pane: Features = {
  "session.start": {
    async post(host) {
      await host.command.register({
        name: "omca",
        description: "Open the OMCA pane: agents, evidence and notepad, or its stats and doctor pages; full takes the whole window",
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
      }
      return undefined;
    },
  },
  "ui.focus": {
    async pre(host, e) {
      if (e.component !== "Pane" || e.requestId !== PANE) return undefined;
      const tab = (await host.state.pane.get()).value?.tab;
      if (tab === "agents") agents.focus(e);
      if (tab === "notepad") notepad.focus(e);
      return undefined;
    },
  },
  "ui.scroll": {
    async pre(host, e) {
      if (e.requestId !== PANE) return undefined;
      // A remote surface has already moved its own scroll container and sends no pointer; any other
      // answer than the engine's own snaps the pane back.
      if (!(await host.session.surfaces()).includes("terminal")) return undefined;
      if (drawnShape !== "") measured = { shape: drawnShape, rows: e.contentRows };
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
      if (tab === "evidence") return evidence.scroll(host, e) ? { answer: {} } : undefined;
      // A key no tab took moves a region: a page key asks for `bodyRows`, Home and End for `contentRows`.
      const step = Math.abs(e.by) === e.bodyRows ? "page" : Math.abs(e.by) === e.contentRows ? "end" : "row";
      if (scrollKeyed(PANE, e.by, step)) {
        host.ui.invalidate();
        return { answer: {} };
      }
      if (tab !== "doctor" || !doctor.scroll(e.by, e.contentRows)) return layout.isPadded ? { answer: {} } : undefined;
      host.ui.invalidate();
      return { answer: {} };
    },
  },
  "ui.render Pane": {
    async pre(host, e) {
      if (e.requestId !== PANE) return undefined;
      return { answer: await draw(host, e) };
    },
  },
};
