import { displayWidth, formatDuration, type Glyphs } from "./ui-kit.ts";
import { mergePieces, type Piece, type ThemeKey, TONE_KEYS } from "./visual.ts";

/** A tool call as a trace draws it; `ok` is null while it runs, and `at` is absent for one recorded without its start. */
export type TraceCall = { readonly tool: string; readonly ok: boolean | null; readonly at?: number; readonly durationMs: number | null };
export type Span = { readonly from: number; readonly to: number };
export type Life = { readonly startedAt: number; readonly endedAt: number | null };

export const ACTS = ["think", "look", "edit", "ran", "running", "failed"] as const;
export type Act = (typeof ACTS)[number];

type Mark = { word: string; bar: string; ascii: string; color: ThemeKey };

// Claude Code's own colors for the same things: its IDE blue for reading and its accept-edits purple for
// an edit. The height says it again without color, and a failure alone fills its cell.
const MARKS: Readonly<Record<Act, Mark>> = {
  think: { word: "thinks", bar: "▁", ascii: "_", color: TONE_KEYS.track },
  look: { word: "reads", bar: "▂", ascii: ".", color: "ide" },
  edit: { word: "edits", bar: "▄", ascii: "=", color: "autoAccept" },
  ran: { word: "ran", bar: "▆", ascii: "#", color: TONE_KEYS.ok },
  running: { word: "running", bar: "▆", ascii: ">", color: TONE_KEYS.active },
  failed: { word: "failed", bar: "█", ascii: "x", color: TONE_KEYS.fail },
};

const EDITS: ReadonlySet<string> = new Set(["Edit", "Write", "NotebookEdit"]);
const RUNS: ReadonlySet<string> = new Set(["Bash", "PowerShell", "Monitor"]);

const barOf = (act: Act, isAscii: boolean): string => (isAscii ? MARKS[act].ascii : MARKS[act].bar);

export function actOf({ tool, ok }: Pick<TraceCall, "tool" | "ok">): Act {
  if (ok === false) return "failed";
  if (EDITS.has(tool)) return "edit";
  if (!RUNS.has(tool)) return "look";
  return ok === null ? "running" : "ran";
}

/**
 * What an agent did through `span`, `width` cells wide: a cell takes the strongest act that touches it, so
 * a short failure is never lost between two long reads. Cells before its start and after its end are blank.
 */
export function trace(calls: readonly TraceCall[], { startedAt, endedAt }: Life, { from, to }: Span, width: number, isAscii: boolean): Piece[] {
  if (width <= 0) return [];
  const perCell = Math.max(1, to - from) / width;
  const cellAt = (time: number) => Math.min(width - 1, Math.max(0, Math.floor((time - from) / perCell)));
  const acts = Array<Act | undefined>(width).fill(undefined);
  const put = (act: Act, start: number, end: number) => {
    for (let cell = cellAt(start); cell <= cellAt(end); cell += 1) {
      const held = acts[cell];
      if (held === undefined || ACTS.indexOf(act) > ACTS.indexOf(held)) acts[cell] = act;
    }
  };
  const last = Math.min(endedAt ?? to, to);
  put("think", startedAt, last);
  for (const call of calls) if (call.at !== undefined) put(actOf(call), call.at, Math.min(last, call.durationMs === null ? last : call.at + call.durationMs));
  return mergePieces(acts.map((act) => (act === undefined ? { text: " " } : { text: barOf(act, isAscii), color: MARKS[act].color })));
}

/** A trace in words, for a screen reader: how many calls of each kind an agent made. */
export function traceWords(calls: readonly TraceCall[]): string {
  const counted = (["look", "edit", "ran", "failed"] as const).flatMap((act) => {
    const count = calls.filter((call) => actOf(call) === act).length;
    return count === 0 ? [] : [`${count} ${COUNTED[act][count === 1 ? 0 : 1]}`];
  });
  return counted.length === 0 ? "no calls yet" : counted.join(", ");
}

const COUNTED = { look: ["read", "reads"], edit: ["edit", "edits"], ran: ["command", "commands"], failed: ["failure", "failures"] } as const;

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const STEPS = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14_400, 43_200, 86_400].map((seconds) => seconds * SECOND);
const TICK_CELLS = 14;

const tickText = (ms: number): string => (ms % MINUTE === 0 && ms > 0 ? formatDuration(ms).replace(/(?<=[mh])00[sm]$/, "") : `${Math.round(ms / SECOND)}s`);

/** The time axis under traces of one `span`: a label where each step begins, and `now` at the right edge while it runs. */
export function axis({ from, to }: Span, width: number, g: Glyphs, isLive: boolean): Piece[] {
  const span = Math.max(1, to - from);
  const step = STEPS.find((one) => (one / span) * width >= TICK_CELLS) ?? span;
  const end = isLive ? "now" : "";
  const pieces: Piece[] = [];
  let used = 0;
  const line = (cells: number) => {
    if (cells <= 0) return;
    pieces.push({ text: cells < 3 ? " ".repeat(cells) : ` ${g.rule.repeat(cells - 2)} `, color: TONE_KEYS.track });
    used += cells;
  };
  for (let at = 0; at <= span; at += step) {
    const text = tickText(at);
    const column = Math.round((at / span) * width);
    if (column + displayWidth(text) + (end === "" ? 0 : displayWidth(end) + 1) > width) break;
    line(column - used);
    pieces.push({ text, color: TONE_KEYS.muted });
    used += displayWidth(text);
  }
  line(width - used - displayWidth(end));
  if (end !== "") pieces.push({ text: end, color: TONE_KEYS.active });
  return pieces;
}

const LEGEND_GAP = 3;

/** What each bar means, as many as fit `width`. */
export function legend(width: number, isAscii: boolean): Piece[] {
  const pieces: Piece[] = [];
  let used = 0;
  for (const act of ["look", "edit", "ran", "failed", "running", "think"] as const) {
    const text = ` ${MARKS[act].word}`;
    const gap = pieces.length === 0 ? 0 : LEGEND_GAP;
    if (used + gap + 1 + displayWidth(text) > width) break;
    if (gap > 0) pieces.push({ text: " ".repeat(gap) });
    pieces.push({ text: barOf(act, isAscii), color: MARKS[act].color }, { text, color: TONE_KEYS.muted });
    used += gap + 1 + displayWidth(text);
  }
  return pieces;
}
