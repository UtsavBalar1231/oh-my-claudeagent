import { inlineMarkdown } from "./markdown.ts";
import { doingNow, endedWith, type Lane } from "./mission.ts";
import { lookOf } from "./agent-type.ts";
import { type Span, trace, type TraceCall, traceWords } from "./trace.ts";
import { COLUMN_GAP, displayWidth, fitEnd, formatDuration, formatUsd, type Glyphs, oneLine, padEnd, shortType } from "./ui-kit.ts";
import { agentKey, fitPieces, type Piece, piecesWidth, TONE_KEYS } from "./visual.ts";

const TRACE_FROM = 64;
const DOING_FROM = 96;
const MIN_TRACE = 12;
const MAX_TRACE = 32;
const TASK_SHARE = 0.3;
const MIN_TASK = 12;
// The most the cost and time take, held for them where no column after the trace takes up the difference.
const RIGHT_CELLS = 15;

export type AgentLine = {
  lane: Lane;
  calls: readonly (TraceCall & { summary: string })[];
  /** The time every row under the prompt shares, so their traces line up. */
  span: Span;
  /** The longest name among those rows. */
  nameCells: number;
  columns: number;
  g: Glyphs;
  home: string;
  /** Words in place of the trace, for a screen reader. */
  isSpoken?: boolean;
};

const muted = (text: string): Piece => ({ text, color: TONE_KEYS.muted });
const gap: Piece = { text: " ".repeat(COLUMN_GAP) };
const pad = (cells: number): Piece => ({ text: " ".repeat(Math.max(0, cells)) });

/** One agent in one row under the prompt: its name, its task, its trace, what it does now, and its time and cost at the right edge. */
export function agentLine({ lane, calls, span, nameCells, columns, g, home, isSpoken = false }: AgentLine): Piece[] {
  const isAscii = g.tier === "ascii";
  const elapsed = formatDuration(Math.max(0, (lane.endedAt ?? span.to) - lane.startedAt));
  const cost = lane.costUsd === null || lane.costUsd <= 0 ? "" : `${lane.costUsd < 0.005 ? "" : "~"}${formatUsd(lane.costUsd)}`;
  const priced: Piece[] = cost === "" ? [] : [muted(cost), gap];
  // A narrow row drops the cost, then cuts the name, so it never runs past its columns.
  const hasCost = nameCells + 2 * COLUMN_GAP + piecesWidth(priced) + displayWidth(elapsed) <= columns;
  const right: Piece[] = [...(hasCost ? priced : []), { text: elapsed }];
  const nameWidth = Math.max(0, Math.min(nameCells, columns - piecesWidth(right) - 2 * COLUMN_GAP));
  const name: Piece = { text: padEnd(fitEnd(shortType(lane.type), nameWidth, g.ellipsis), nameWidth), color: agentKey(lookOf(lane)), bold: true };
  const room = columns - nameWidth - COLUMN_GAP - piecesWidth(right) - COLUMN_GAP;
  const task = inlineMarkdown(oneLine(lane.description));
  const now = lane.endedAt === null ? doingNow(lane, calls, span.to, home, g.mask).pieces : endedWith(lane, g, home);
  const cell = (pieces: readonly Piece[], cells: number): Piece[] => {
    const shown = fitPieces(pieces, cells, g.ellipsis);
    return [...shown, pad(cells - piecesWidth(shown))];
  };
  if (columns < TRACE_FROM) return [name, gap, ...cell(task.length === 0 ? now : task, Math.max(0, room)), gap, ...right];
  const traceCells = Math.min(MAX_TRACE, Math.max(MIN_TRACE, Math.floor(columns * 0.18)));
  const hasDoing = columns >= DOING_FROM;
  const spare = hasDoing ? 0 : Math.max(0, RIGHT_CELLS - piecesWidth(right));
  const left = room - spare - traceCells - COLUMN_GAP - (hasDoing ? COLUMN_GAP : 0);
  const taskCells = hasDoing ? Math.max(MIN_TASK, Math.min(displayWidth(oneLine(lane.description)), Math.floor(columns * TASK_SHARE))) : left;
  // The task's column is as wide on every row, so the traces under one another start together.
  const column = hasDoing ? Math.max(MIN_TASK, Math.floor(columns * TASK_SHARE)) : taskCells;
  const did = isSpoken ? cell([muted(traceWords(calls))], traceCells) : trace(calls, lane, span, traceCells, isAscii);
  return [name, gap, ...cell(task, column), gap, ...did, ...(hasDoing ? [gap, ...cell(now, Math.max(0, left - column))] : [pad(spare)]), gap, ...right];
}
