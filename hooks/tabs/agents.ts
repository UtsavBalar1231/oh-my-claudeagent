import type { RenderElement } from "claude-code";
import { lookOf } from "../../src/core/agent-type.ts";
import { doingNow, endedWith, finishedRow, hasUsage, type Lane, ordered, shortModel, toolLabel } from "../../src/core/mission.ts";
import { axis, legend, type Span, trace, type TraceCall, traceWords } from "../../src/core/trace.ts";
import { agentGlyph, COLUMN_GAP, displayWidth, fitEnd, formatDuration, formatTokens, formatUsd, oneLine, padEnd, shortType } from "../../src/core/ui-kit.ts";
import { agentKey, fitPieces, levelMark, type Piece, redact, TONE_KEYS, wrapPieces } from "../../src/core/visual.ts";
import { inlineMarkdown } from "../../src/core/markdown.ts";
import { callsOf } from "../agents-tracker.ts";
import type { Input } from "../dispatch.ts";
import type { Host, State } from "../host.ts";
import { boxOf, frame, keyOf, show, stateOf } from "../mascot-player.ts";
import { blanks, refocus, type TabView, type View } from "../pane.ts";
import { Keys, label, muted, pressBlock, pressRow, Section, sides, spaces } from "../rows.ts";
import { GUTTER } from "../regions.ts";
import { boxSize, isRemote, Line } from "../ui.ts";
import * as page from "./agent-page.ts";
import { Empty } from "./empty.ts";

// A lane is its mascot beside three rows: who and what, its trace, and what it does now or said at its end.
const TEXT_ROWS = 3;
const ASCII_GUTTER = 1;
// Narrower than this much text a lane drops its mascot, and shorter than every open lane's rows the tab draws two rows each.
const MIN_BLOCK_TEXT = 30;
const COMPACT_ROWS = 2;
// The rows the preview needs to say anything: a blank one, its heading and three calls.
const MIN_PREVIEW_ROWS = 5;
const MAX_REPLY_ROWS = 6;
const TOOL_CELLS = 7;

type Page = State["pages"][string];
type Call = TraceCall & { summary: string };

// The first lane in view, and the lane whose control holds the ring. While lanes are hidden, the
// latest drawing's lanes, its last first lane and where a window from a lane ends; none otherwise.
let first = 0;
let cursor: string | undefined;
let laid: { ids: readonly string[]; max: number; stop: number; windowEnd: (from: number) => number } | undefined;

const NO_LANE = { prompt: "", calls: 0, tool: null, output: "", result: "" } as const;

export async function lanesOf(host: Host): Promise<Lane[]> {
  const [{ value: agents = {} }, { value: lanes = {} }] = await Promise.all([host.state.agents.get(), host.state.lanes.get()]);
  return ordered(Object.entries(agents).map(([id, row]) => ({ id, ...row, ...NO_LANE, ...lanes[id] })));
}

const words = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/**
 * A scroll key: an arrow steps the ring a lane, a page key a window of lanes, Home and End to the
 * ends, and the window follows; false while every lane shows or the agent page is open.
 */
export function scroll(host: Host, e: Input<"ui.scroll">): boolean {
  if (laid === undefined) return false;
  const { ids, max, stop, windowEnd } = laid;
  const at = cursor === undefined ? -1 : ids.indexOf(cursor);
  const from = at >= first && at < stop ? at : e.by > 0 ? first - 1 : stop;
  const isPage = Math.abs(e.by) === e.bodyRows;
  const isEnd = !isPage && Math.abs(e.by) === e.contentRows;
  const to = isEnd ? (e.by > 0 ? ids.length - 1 : 0) : clamp(from + Math.sign(e.by) * (isPage ? stop - first : 1), 0, ids.length - 1);
  if (to < first) first = to;
  while (to >= windowEnd(first) && first < max) first += 1;
  cursor = ids[to];
  host.ui.invalidate();
  if (cursor !== undefined) refocus(host, page.openKey(cursor), "agents");
  return true;
}

/** Notes the lane whose control takes the ring: a key steps on from it, and the preview shows it. */
export function focus(host: Host, e: Input<"ui.focus">): void {
  if (!e.element?.startsWith("open-")) return;
  const id = e.element.slice("open-".length);
  if (id !== cursor) host.ui.invalidate();
  cursor = id;
}

// The agents that ran together: a lane joins the latest wave while one in it still runs or ended after the lane began.
function lastWave(lanes: readonly Lane[]): Lane[] {
  let wave: Lane[] = [];
  let until = Number.NEGATIVE_INFINITY;
  for (const lane of lanes.toSorted((a, b) => a.startedAt - b.startedAt)) {
    if (lane.startedAt > until) wave = [];
    wave.push(lane);
    until = Math.max(until, lane.endedAt ?? Number.POSITIVE_INFINITY);
  }
  return wave;
}

/** An estimate, marked as one; the smallest already says it is less than a cent. */
const roughly = (usd: number): string => (usd < 0.005 ? formatUsd(usd) : `~${formatUsd(usd)}`);
const costOf = (lane: Lane): Piece[] => (hasUsage(lane) && lane.costUsd !== null ? [muted(roughly(lane.costUsd)), spaces(COLUMN_GAP)] : []);
const elapsedOf = (lane: Lane, now: number): Piece => {
  const text = formatDuration((lane.endedAt ?? now) - lane.startedAt);
  return lane.endedAt === null ? { text } : muted(text);
};

/** Who works on what, with its cost and time at the right edge. */
function whoRow(view: View, lane: Lane, width: number, hasGlyph: boolean): Piece[] {
  const { g, now } = view;
  const task = inlineMarkdown(oneLine(lane.description));
  const right = [...costOf(lane), elapsedOf(lane, now)];
  const glyph: Piece[] = hasGlyph ? [{ text: `${agentGlyph(lane.type, g)} `, color: agentKey(lookOf(lane)) }] : [];
  return sides([...glyph, label(shortType(lane.type)), spaces(COLUMN_GAP), ...task], right, width, g.ellipsis);
}

/** What it does now with how long that has taken, or how it ended. */
function nowRow(view: View, lane: Lane, calls: readonly Call[], width: number): Piece[] {
  const { g, now, home } = view;
  if (lane.endedAt !== null) return fitPieces(endedWith(lane, g, home), width, g.ellipsis);
  const { pieces, since } = doingNow(lane, calls, now, home, g.mask);
  return sides(pieces, since === null ? [] : [muted(formatDuration(Math.max(0, now - since)))], width, g.ellipsis);
}

/** The calls an agent made, the newest last, in at most `most` rows. */
export function callRows(view: View, calls: readonly Call[], most: number, isOpen: boolean): RenderElement[] {
  const { kit, g, width, now, home } = view;
  return calls.slice(-most).map((call) => {
    const isRunning = call.ok === null && isOpen;
    const mark = isRunning ? { glyph: g.running, color: TONE_KEYS.active } : call.ok === null ? { glyph: g.pending, color: TONE_KEYS.muted } : levelMark(call.ok ? "ok" : "fail", g);
    const took = isRunning && call.at !== undefined ? Math.max(0, now - call.at) : call.durationMs;
    const time = took === null ? "" : took < 1000 ? `${took}ms` : formatDuration(took);
    const tool = toolLabel(call.tool);
    const lead: Piece[] = [{ text: `${mark.glyph} `, color: mark.color }, { text: padEnd(tool, TOOL_CELLS), bold: true }, { text: " " }];
    return Line(kit, sides([...lead, { text: redact(call.summary, home, g.mask).text }], [isRunning ? { text: time, color: TONE_KEYS.active } : muted(time)], width, g.ellipsis));
  });
}

/** The current agent's latest calls and, once it ended, its reply, in the `room` the lanes leave. */
function preview(view: View, lane: Lane | undefined, kept: Page | undefined, room: number): { elements: RenderElement[]; rows: number } {
  if (lane === undefined || room < MIN_PREVIEW_ROWS) return { elements: [], rows: 0 };
  const { kit, g, home, width } = view;
  const calls = callsOf(lane.id, kept);
  const said = lane.endedAt === null ? "" : redact(kept?.reply ?? lane.result, home, g.mask).text;
  const lines = said.trim() === "" ? [] : said.trim().split("\n").flatMap((line) => wrapPieces(inlineMarkdown(line), width));
  const free = room - 2;
  const replyRows = lines.length === 0 ? 0 : Math.min(lines.length, MAX_REPLY_ROWS, Math.max(1, Math.floor(free / 2)));
  const callsShown = callRows(view, calls, free - (replyRows === 0 ? 0 : replyRows + 1), lane.endedAt === null);
  const reply = lines.slice(0, replyRows).map((line, at) => Line(kit, at === replyRows - 1 && lines.length > replyRows ? fitPieces([...line, { text: g.ellipsis }], width, g.ellipsis) : line));
  const facts = [lane.model === "" ? "" : shortModel(lane.model), lane.effort === null ? "" : String(lane.effort), words(lane.calls, "call")].filter((fact) => fact !== "").join(` ${g.dot} `);
  const body = [...(callsShown.length === 0 && reply.length === 0 ? [Line(kit, [muted("No tool calls yet.")])] : callsShown), ...(reply.length > 0 && callsShown.length > 0 ? blanks(view, 1) : []), ...reply];
  const name = shortType(lane.type);
  // A heading never cuts its tail, so a narrow pane cuts the facts to keep the name.
  const tail = fitEnd(facts, Math.max(0, width - displayWidth(name) - 5), g.ellipsis);
  return { elements: [...blanks(view, 1), Section(view, name, tail), ...body], rows: 2 + body.length };
}

// What a lane takes in the list: `lead` is the blank row between it and the lane above, or the heading of the earlier ones.
type Item = { lane: Lane; lead: "blank" | "heading" | null; rows: number; draw: (isFirst: boolean) => RenderElement };

export const view: TabView = async (host, view) => {
  const lanes = await lanesOf(host);
  if (lanes.length === 0) {
    laid = undefined;
    return Empty(host, view, "No agents yet", "Each one gets a lane here with a live trace of what it does. Ask Claude to use the explorer to find something, and watch it work.");
  }
  const open = (await host.state.agentPage.get()).value?.id;
  const pages = (await host.state.pages.get()).value ?? {};
  const shownLane = lanes.find((lane) => lane.id === open);
  if (shownLane !== undefined) {
    laid = undefined;
    return page.view(host, view, shownLane, lanes);
  }
  const { kit, g, width, now } = view;
  const isRemoteDrawing = isRemote(kit);
  const room = isRemoteDrawing ? Number.POSITIVE_INFINITY : Math.max(0, view.rows - 1);
  const running = lanes.filter((lane) => lane.endedAt === null);
  const finished = lanes.filter((lane) => lane.endedAt !== null);
  const wave = lastWave(lanes);
  const recent = finished.filter((lane) => wave.includes(lane));
  const box = boxOf(TEXT_ROWS);
  const mascot = view.isAscii || view.isSpoken ? { columns: ASCII_GUTTER, rows: 1 } : boxSize(box);
  const textWidth = width - mascot.columns - (isRemoteDrawing ? COLUMN_GAP : GUTTER);
  const blockRows = Math.max(TEXT_ROWS, mascot.rows);
  // A block-character mascot is a row taller than the text, which sets the lanes apart by itself.
  const gap = blockRows > TEXT_ROWS ? 0 : 1;
  const rowsOf = (blocks: number, others = 2) => {
    const count = running.length + blocks;
    const rest = Math.min(finished.length - blocks, others);
    return count * blockRows + Math.max(0, count - 1) * gap + (rest === 0 ? 0 : rest + 1 + (count === 0 ? 0 : 1));
  };
  const canRelax = textWidth >= MIN_BLOCK_TEXT && rowsOf(0) <= room;
  // The latest wave's finished agents keep their lanes, newest first, as far as the rows hold, so a wave that just ended still shows whole.
  const blockCount = canRelax ? (Array.from({ length: recent.length + 1 }, (_, n) => recent.length - n).find((n) => rowsOf(n) <= room) ?? 0) : 0;
  const isRelaxed = canRelax && running.length + blockCount > 0;
  const blocked = new Set((isRelaxed ? recent.slice(0, blockCount) : []).map((lane) => lane.id));
  const traced = [...running, ...recent.filter((lane) => blocked.has(lane.id))];
  const span: Span = { from: Math.min(now, ...traced.map((lane) => lane.startedAt)), to: running.length > 0 ? now : Math.max(...traced.map((lane) => lane.endedAt ?? now)) };
  const drawnMascots: Parameters<typeof show>[2][number][] = [];
  const openPage = (lane: Lane) => () => page.open(host, view, lane.id);
  const blockItem = (lane: Lane, lead: Item["lead"]): Item => ({
    lane,
    lead: gap === 0 && lead === "blank" ? null : lead,
    rows: blockRows,
    draw: (isFirst) => {
      const calls = callsOf(lane.id, pages[lane.id]);
      const state = stateOf(lane);
      const picture = kit.mascot(lookOf(lane), state, keyOf(lane.id), frame(), box);
      if (picture !== null) drawnMascots.push({ id: lane.id, type: lookOf(lane), state, box });
      const icon = picture ?? kit.Text({ color: agentKey(lookOf(lane)), children: [agentGlyph(lane.type, g)] });
      const lines = [whoRow(view, lane, textWidth, false), view.isSpoken ? [muted(traceWords(calls))] : trace(calls, lane, span, textWidth, view.isAscii), nowRow(view, lane, calls, textWidth)];
      const card = pressBlock(view, { key: page.openKey(lane.id), label: `${shortType(lane.type)}: ${oneLine(lane.description)}`, width: textWidth, isFirst, lines, onPress: openPage(lane) });
      return kit.Box({ key: `agent-${lane.id}`, flexDirection: "row", ...(isRemoteDrawing ? { columnGap: COLUMN_GAP } : {}), children: [kit.Box({ width: mascot.columns, flexShrink: 0, children: [icon] }), card] });
    },
  });
  const compactItem = (lane: Lane, lead: Item["lead"]): Item => ({
    lane,
    lead,
    rows: COMPACT_ROWS,
    draw: (isFirst) => {
      const calls = callsOf(lane.id, pages[lane.id]);
      const cells = Math.floor((width - COLUMN_GAP) / 2);
      const below = [spaces(2), ...(view.isSpoken ? fitPieces([muted(traceWords(calls))], cells - 2, g.ellipsis) : trace(calls, lane, span, cells - 2, view.isAscii)), spaces(COLUMN_GAP), ...nowRow(view, lane, calls, width - cells - COLUMN_GAP)];
      return kit.Box({ key: `agent-${lane.id}`, marginLeft: isRemoteDrawing ? 0 : -GUTTER, children: [pressBlock(view, { key: page.openKey(lane.id), label: `${shortType(lane.type)}: ${oneLine(lane.description)}`, width, isFirst, lines: [whoRow(view, lane, width, true), below], onPress: openPage(lane) })] });
    },
  });
  const current = lanes.some((lane) => lane.id === cursor) ? cursor : lanes[0]?.id;
  const lineItem = (lane: Lane, lead: Item["lead"]): Item => ({
    lane,
    lead,
    rows: 1,
    draw: (isFirst) => pressRow(view, { key: page.openKey(lane.id), label: `${shortType(lane.type)}: ${oneLine(lane.description)}`, body: finishedRow(lane, { width, g, now }, view.home), isCurrent: isFirst || (cursor !== undefined && lane.id === current), onPress: openPage(lane) }),
  });
  const rest = finished.filter((lane) => !blocked.has(lane.id));
  const items: Item[] = [
    ...traced.map((lane, n) => (isRelaxed ? blockItem(lane, n > 0 ? "blank" : null) : compactItem(lane, null))),
    ...rest.map((lane, n) => lineItem(lane, n === 0 && traced.length > 0 && isRelaxed ? "heading" : null)),
  ];
  const leadRows = (item: Item, isTop: boolean) => (item.lead === "heading" ? (isTop ? 1 : 2) : item.lead === "blank" && !isTop ? 1 : 0);
  const heightAt = (index: number, from: number): number => {
    const item = items[index];
    return item === undefined ? 0 : item.rows + leadRows(item, index === from);
  };
  // Whole lanes from `from`, with a row for each cue. One lane shows even where it overfills.
  const windowEnd = (from: number): number => {
    const cues = from > 0 ? 1 : 0;
    let left = 0;
    for (let index = from; index < items.length; index += 1) left += heightAt(index, from);
    if (left <= room - cues) return items.length;
    let used = 0;
    let stop = from;
    while (stop < items.length && used + heightAt(stop, from) <= room - cues - 1) {
      used += heightAt(stop, from);
      stop += 1;
    }
    return Math.max(stop, from + 1);
  };
  const max = items.findIndex((_, from) => windowEnd(from) === items.length);
  const from = isRemoteDrawing ? 0 : clamp(first, 0, max);
  const stop = windowEnd(from);
  const isCut = from > 0 || stop < items.length;
  if (!isRemoteDrawing) {
    first = from;
    laid = isCut ? { ids: items.map((item) => item.lane.id), max, stop, windowEnd } : undefined;
  }
  const cue = (text: string) => Line(kit, [muted(fitEnd(text, width, g.ellipsis))]);
  const above = from > 0 ? [cue(`${g.up} ${from} more`)] : [];
  const below = stop < items.length ? [cue(`${g.down} ${items.length - stop} more`)] : [];
  const isFocusable = items.slice(from, stop).some((item) => item.lane.id === current);
  const key: RenderElement[] = [];
  let used = items.slice(from, stop).reduce((sum, _, n) => sum + heightAt(from + n, from), above.length + below.length);
  // The axis and what its bars mean, under the traces they explain, once every lane fits.
  if (isRelaxed && !isCut && !isRemoteDrawing && !view.isSpoken && room - used >= 2 + (rest.length > 0 ? 0 : 1)) {
    const indent = spaces(mascot.columns + GUTTER);
    key.push(...blanks(view, 1), Line(kit, [indent, ...axis(span, textWidth, g, running.length > 0)]));
    if (room - used >= 3) key.push(Line(kit, [indent, ...legend(textWidth, view.isAscii)]));
    used += key.length;
  }
  const shown: RenderElement[] = [];
  for (const [n, item] of items.slice(from, stop).entries()) {
    if (item === items[traced.length] && isRelaxed) shown.push(...key.splice(0));
    const lead = leadRows(item, n === 0);
    if (item.lead === "heading") shown.push(...blanks(view, lead - 1), Section(view, "Earlier", String(rest.length)));
    else shown.push(...blanks(view, lead));
    shown.push(item.draw(isFocusable ? item.lane.id === current : n === 0));
  }
  shown.push(...key);
  show(host, kit, drawnMascots);
  const lane = lanes.find((one) => one.id === current);
  const detail = isCut || isRemoteDrawing ? { elements: [], rows: 0 } : preview(view, lane, lane === undefined ? undefined : pages[lane.id], room - used);
  if (!isRemoteDrawing && isCut) view.layout.lists.push({ left: 0, top: 0, width, height: used, move: (by) => (first = clamp(first + by, 0, max)) });
  const tokens = lanes.reduce((sum, one) => sum + one.inputTokens + one.outputTokens, 0);
  const cost = lanes.reduce((sum, one) => sum + (one.costUsd ?? 0), 0);
  const actions = lane === undefined ? [] : [{ hotkey: page.VIEW, label: view.viewing === lane.id ? "Back to main" : "Transcript", work: () => page.switchView(host, lane.id, view.viewing === lane.id) }];
  const working = running.filter((one) => one.status === "running").length;
  const status = [...(working > 0 ? [`${working} working`] : []), ...(running.length > working ? [`${running.length - working} waiting`] : []), ...(finished.length > 0 ? [`${finished.length} finished`] : []), ...(tokens > 0 ? [`${formatTokens(tokens)} tokens`] : []), ...(cost > 0 ? [roughly(cost)] : [])];
  return [...above, ...shown, ...below, ...detail.elements, ...(isRemoteDrawing ? [] : blanks(view, room - used - detail.rows)), Keys(view, "agents-keys", actions, status), ...(isCut ? blanks(view, 1) : [])];
};
