import type { RenderElement } from "claude-code";
import { lookOf } from "../../src/core/agent-type.ts";
import { hasUsage, type Lane, shortModel, stateWord, statusMark } from "../../src/core/mission.ts";
import { trace, traceWords } from "../../src/core/trace.ts";
import { agentGlyph, clockOf, COLUMN_GAP, formatDuration, formatTokens, formatUsd, KEYS, oneLine, shortType } from "../../src/core/ui-kit.ts";
import { agentKey, fitPieces, type Piece } from "../../src/core/visual.ts";
import { callsOf, loadPage } from "../agents-tracker.ts";
import { type Host, type State, update } from "../host.ts";
import { boxOf, frame, keyOf, show, stateOf } from "../mascot-player.ts";
import { blanks, refocus, type View } from "../pane.ts";
import { markdownUnits, resetOffset, type Unit } from "../regions.ts";
import { type Key, Keys, label, muted, Page, Section, spaced } from "../rows.ts";
import { boxSize, isRemote, Line } from "../ui.ts";
import { callRows } from "./agents.ts";

const BACK = "b";
const COPY = "c";
export const VIEW = "v";
const BODY_KEY = "page-body";
const HEAD_ROWS = 4;
// Narrower than the mascot and this much text, or shorter than its header and a few rows of page, the header is two lines.
const MIN_TEXT_CELLS = 24;
const MIN_ROWS = HEAD_ROWS + 8;

export const openKey = (id: string): string => `open-${id}`;

const showPage = (host: Host, id: string | null): Promise<void> => update(host.state.agentPage, () => ({ id }));

export async function open(host: Host, view: View, id: string, isStepping = false): Promise<void> {
  await loadPage(host, id);
  resetOffset(BODY_KEY);
  await showPage(host, id);
  // The engine keeps its focus by position; a step to the next page leaves it on the key that was pressed.
  if (isRemote(view.kit) || !isStepping) refocus(host, BACK, "agents");
}

async function close(host: Host, id: string): Promise<void> {
  await showPage(host, null);
  refocus(host, openKey(id), "agents");
}

export async function switchView(host: Host, id: string, isViewing: boolean): Promise<void> {
  const { deny } = await host.ui.view(isViewing ? {} : { agentId: id });
  if (deny !== undefined) host.ui.toast(`Could not switch the view: ${deny}`);
}

async function copyBrief(host: Host, brief: string): Promise<void> {
  const copied = await host.ui.copy({ text: brief });
  host.ui.toast(copied.isCopied ? "Copied the brief" : `Could not copy the brief: ${copied.reason}`);
}

function header(host: Host, view: View, lane: Lane, calls: ReturnType<typeof callsOf>): RenderElement[] {
  const { g, kit, now, width } = view;
  const mark = statusMark(lane.status, g);
  const dot = muted(` ${g.dot} `);
  const facts = (parts: readonly string[]): Piece[] => parts.filter((part) => part !== "").flatMap((part, at) => [...(at === 0 ? [] : [dot]), muted(part)]);
  const who: Piece[] = [label(shortType(lane.type)), ...(lane.description === "" ? [] : [{ text: `  ${oneLine(lane.description)}` }])];
  const used = hasUsage(lane) ? [`${formatTokens(lane.inputTokens + lane.outputTokens)} tokens`, lane.costUsd === null ? "" : `~${formatUsd(lane.costUsd)}`] : [];
  const state: Piece[] = [{ text: `${mark.glyph} `, color: mark.color }, { text: stateWord(lane) }, dot, ...facts([formatDuration((lane.endedAt ?? now) - lane.startedAt), ...used])];
  const model = facts([lane.model === "" ? "" : shortModel(lane.model), lane.effort === null ? "" : String(lane.effort), `started ${clockOf(lane.startedAt)}`, lane.endedAt === null ? "" : `ended ${clockOf(lane.endedAt)}`]);
  const box = boxOf(HEAD_ROWS);
  const { columns } = boxSize(box);
  const room = width - columns - COLUMN_GAP;
  const status = stateOf(lane);
  const isBig = room >= MIN_TEXT_CELLS && view.rows >= MIN_ROWS;
  const mascot = isBig ? kit.mascot(lookOf(lane), status, keyOf(lane.id), frame(), box) : null;
  show(host, kit, mascot === null ? [] : [{ id: lane.id, type: lookOf(lane), state: status, box }]);
  const lines = (cells: number, rows: readonly Piece[][]) => rows.map((row) => Line(kit, fitPieces(row, cells, g.ellipsis)));
  const traceOf = (cells: number): Piece[] => (view.isSpoken ? [muted(traceWords(calls))] : trace(calls, lane, { from: lane.startedAt, to: lane.endedAt ?? now }, cells, view.isAscii));
  const glyph: Piece = { text: `${agentGlyph(lane.type, g)} `, color: agentKey(lookOf(lane)) };
  if (mascot === null) return lines(width, isBig ? [[glyph, ...who], state, model, traceOf(width)] : [[glyph, ...who], state]);
  return [
    kit.Box({
      key: "page-header",
      flexDirection: "row",
      columnGap: COLUMN_GAP,
      children: [kit.Box({ width: columns, flexShrink: 0, children: [mascot] }), kit.Box({ flexDirection: "column", width: room, children: lines(room, [who, state, model, traceOf(room)]) })],
    }),
  ];
}

export async function view(host: Host, view: View, lane: Lane, lanes: readonly Lane[]): Promise<readonly RenderElement[]> {
  const { g, kit, width } = view;
  const page: State["pages"][string] | undefined = (await host.state.pages.get()).value?.[lane.id];
  const calls = callsOf(lane.id, page);
  const isViewing = view.viewing === lane.id;
  const at = lanes.indexOf(lane);
  const step = (by: number) => {
    const to = lanes[at + by];
    return to === undefined ? undefined : open(host, view, to.id, true);
  };
  const keys: Key[] = [
    { hotkey: BACK, label: "Back", work: () => close(host, lane.id) },
    { hotkey: KEYS.next, label: "Next", work: () => step(1), isOff: at >= lanes.length - 1 },
    { hotkey: KEYS.prev, label: "Previous", short: "Prev", work: () => step(-1), isOff: at <= 0 },
    { hotkey: VIEW, label: isViewing ? "Back to main" : "Transcript", short: isViewing ? "Main" : "View", work: () => switchView(host, lane.id, isViewing) },
    ...(page === undefined ? [] : [{ hotkey: COPY, label: "Copy brief", short: "Copy", work: () => copyBrief(host, page.brief) }]),
    { hotkey: KEYS.reload, label: "Reload", work: () => loadPage(host, lane.id) },
  ];
  const head = header(host, view, lane, calls);
  const none = (text: string): Unit[] => [{ element: Line(kit, fitPieces([muted(text)], width, g.ellipsis)), rows: 1 }];
  const section = (name: string, tail: string, units: readonly Unit[]): Unit[] => [{ element: Section(view, name, tail), rows: 1 }, ...units];
  const markdown = (key: string, text: string, empty: string): Unit[] => (text.trim() === "" ? none(empty) : markdownUnits(kit, text, width, key));
  const activity = section("Activity", `${lane.calls} call${lane.calls === 1 ? "" : "s"}`, calls.length === 0 ? none("No tool calls yet.") : callRows(view, calls, calls.length, lane.endedAt === null).map((element) => ({ element, rows: 1 })));
  const parts =
    page === undefined
      ? [activity]
      : [
          ...(page.reply.trim() === "" && lane.endedAt === null ? [] : [section("Reply", "", markdown("reply", page.reply, "It ended without a reply."))]),
          activity,
          section("Brief", page.source === "messages" ? "" : "as first sent", markdown("brief", page.brief, "None was recorded.")),
        ];
  const isTall = view.rows >= MIN_ROWS || isRemote(kit);
  const rows = head.length === 1 ? HEAD_ROWS : head.length;
  return Page(view, { key: BODY_KEY, head: [...head, ...blanks(view, isTall ? 1 : 0)], headRows: rows + (isTall ? 1 : 0), units: isTall ? spaced(view, parts) : parts.flat(), keys: [Keys(view, "page-keys", keys, [`${at + 1} of ${lanes.length}`])] });
}
