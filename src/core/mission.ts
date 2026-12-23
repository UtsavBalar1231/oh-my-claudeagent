import { contentLines, inlineMarkdown } from "./markdown.ts";
import { inputText } from "./tool-input.ts";
import { type Act, actOf, type TraceCall } from "./trace.ts";
import { COLUMN_GAP, displayWidth, formatDuration, type Glyphs, oneLine, padStart, shortType } from "./ui-kit.ts";
import { fitPieces, levelMark, mergePieces, type Piece, piecesWidth, redact, type ThemeKey, TONE_KEYS } from "./visual.ts";

/** `mcp__server__tool` as its tool's own name; every other tool as named. */
export const toolLabel = (name: string): string => (name.startsWith("mcp__") ? name.slice(name.lastIndexOf("__") + 2) : name);

const DETAIL_FIELD: Readonly<Record<string, string>> = {
  Bash: "command",
  PowerShell: "command",
  Monitor: "command",
  Read: "file_path",
  Edit: "file_path",
  Write: "file_path",
  NotebookEdit: "notebook_path",
  LSP: "filePath",
  Grep: "pattern",
  Glob: "pattern",
  WebFetch: "url",
  WebSearch: "query",
  Agent: "description",
};

/** What a call works on, in one line: a path under `root` relative to it. Unredacted. */
export function toolDetail(name: string, input: unknown, root: string): string {
  const field = Object.hasOwn(DETAIL_FIELD, name) ? DETAIL_FIELD[name] : undefined;
  const value = oneLine(field === undefined ? "" : inputText(input, field));
  const base = root.replace(/[\\/]+$/, "");
  return base !== "" && (value.startsWith(`${base}/`) || value.startsWith(`${base}\\`)) ? value.slice(base.length + 1) : value;
}

export const firstLine = (text: string): string => contentLines(text)[0] ?? "";
export const lastLine = (text: string): string => contentLines(text).at(-1) ?? "";

type Effort = "low" | "medium" | "high" | "xhigh" | "max" | number;
type Status = "running" | "idle" | "waiting" | "pending" | "answer" | "aborted" | "refusal" | "error" | "gone";

export type Lane = {
  id: string;
  type: string;
  forkOf?: string;
  description: string;
  model: string;
  effort: Effort | null;
  startedAt: number;
  endedAt: number | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  status: Status;
  prompt: string;
  calls: number;
  tool: { name: string; detail: string } | null;
  output: string;
  result: string;
};

export type LaneLook = { width: number; g: Glyphs; now: number };

/** The model as the panes name it: no `claude-` prefix and no date suffix. */
export const shortModel = (model: string): string => model.replace(/^claude-/, "").replace(/-\d{8}$/, "");

const ELAPSED = 6;

const SHELLS: Readonly<Record<string, string>> = { Bash: "bash", Monitor: "bash", PowerShell: "powershell" };

/** The highlighter language of a tool that runs a shell command, so the command can be drawn as code. */
export const shellLanguage = (tool: string): string | undefined => (Object.hasOwn(SHELLS, tool) ? SHELLS[tool] : undefined);

const redactLine = (text: string, home: string, mask: string): string => redact(text, home, mask).text;

/** Whether the agent has reported any tokens yet. */
export const hasUsage = (lane: Lane): boolean => lane.inputTokens + lane.outputTokens > 0;

/** The word for an agent's state: `running`, or how it ended. */
export const stateWord = (lane: Lane): string => (lane.status === "running" ? "running" : (STATUS_WORDS[lane.status] ?? lane.status));

export const STATUS_WORDS: Readonly<Partial<Record<Status, string>>> = {
  idle: "idle",
  waiting: "waiting",
  pending: "pending",
  answer: "done",
  aborted: "stopped",
  refusal: "refused",
  error: "failed",
  gone: "ended",
};

export function statusMark(status: Status, g: Glyphs): { glyph: string; color: ThemeKey } {
  switch (status) {
    case "running":
      return { glyph: g.agent, color: TONE_KEYS.active };
    case "idle":
    case "waiting":
    case "pending":
      return { glyph: g.pending, color: TONE_KEYS.muted };
    case "answer":
      return levelMark("ok", g);
    case "aborted":
    case "refusal":
      return levelMark("warn", g);
    case "error":
      return levelMark("fail", g);
    case "gone":
      return { glyph: g.pending, color: TONE_KEYS.muted };
  }
}

/** A stretch with no call under way that is long enough to say so: a model rarely thinks for this long between two calls. */
export const QUIET_MS = 120_000;

const DOING: Readonly<Record<Act, string>> = { look: "reading", edit: "editing", ran: "running", running: "running", failed: "running", think: "thinking" };
const WAITS: Readonly<Partial<Record<Status, string>>> = { waiting: "waiting for work it started", idle: "idle until it gets a message", pending: "starting" };

export type Doing = { pieces: Piece[]; since: number | null };

/**
 * What an open agent does now, in words: the call under way, or that it thinks, or how long it has been
 * quiet; `since` is when that began. A long command is never called quiet.
 */
export function doingNow(lane: Pick<Lane, "status" | "startedAt">, calls: readonly (TraceCall & { summary: string })[], now: number, home: string, mask: string): Doing {
  const wait = WAITS[lane.status];
  if (wait !== undefined) return { pieces: [{ text: wait, color: TONE_KEYS.muted }], since: null };
  const open = calls.findLast((call) => call.ok === null);
  if (open !== undefined) {
    const detail = redactLine(open.summary, home, mask);
    const isShell = shellLanguage(open.tool) !== undefined;
    return {
      pieces: [{ text: DOING[actOf(open)], color: TONE_KEYS.active }, { text: ` ${detail === "" || (!isShell && actOf(open) === "look" && detail === open.tool) ? toolLabel(open.tool) : detail}` }],
      since: open.at ?? null,
    };
  }
  const last = calls.at(-1);
  const since = last?.at === undefined ? lane.startedAt : last.at + (last.durationMs ?? 0);
  if (now - since >= QUIET_MS) return { pieces: [{ text: `quiet for ${formatDuration(now - since)}`, color: TONE_KEYS.warn }], since: null };
  return { pieces: [{ text: calls.length === 0 ? "starting" : "thinking", color: TONE_KEYS.muted }], since: null };
}

/** How an ended agent finished: its mark, then what it said, or its state's word when it said nothing. */
export function endedWith(lane: Lane, g: Glyphs, home: string): Piece[] {
  const mark = statusMark(lane.status, g);
  return [{ text: `${mark.glyph} `, color: mark.color }, ...outcome(lane, g, home)];
}

/** What a finished agent said, muted: its result's first line as markdown, or its status word when it gave none. */
function outcome(lane: Lane, g: Glyphs, home: string): Piece[] {
  const word = STATUS_WORDS[lane.status] ?? "";
  const said = inlineMarkdown(redactLine(lane.result, home, g.mask), { color: TONE_KEYS.muted });
  if (said.length === 0) return word === "" ? [] : [{ text: word, color: TONE_KEYS.muted }];
  return lane.status === "answer" ? said : [{ text: `${word} ${g.dot} `, color: TONE_KEYS.muted }, ...said];
}

/** A finished agent in one dim line: status glyph, type, its task, its result in the cells the task leaves, and how long it ran. */
export function finishedRow(lane: Lane, look: LaneLook, home: string): Piece[] {
  const { g, width } = look;
  const mark = statusMark(lane.status, g);
  const duration = padStart(formatDuration((lane.endedAt ?? look.now) - lane.startedAt), ELAPSED);
  const head = `${mark.glyph} ${shortType(lane.type)}`;
  const room = Math.max(0, width - displayWidth(head) - COLUMN_GAP - ELAPSED);
  const dot: Piece = { text: ` ${g.dot} `, color: TONE_KEYS.muted };
  const task = lane.description === "" ? [] : [dot, ...inlineMarkdown(oneLine(lane.description), { color: TONE_KEYS.muted })];
  const body = fitPieces([...task, dot, ...outcome(lane, g, home)], room, g.ellipsis);
  const pad = { text: " ".repeat(Math.max(0, room - piecesWidth(body))), color: TONE_KEYS.muted };
  return [
    { text: `${mark.glyph} `, color: mark.color },
    ...mergePieces([{ text: shortType(lane.type), color: TONE_KEYS.muted }, ...body, pad]),
    { text: `${" ".repeat(COLUMN_GAP)}${duration}`, color: TONE_KEYS.muted },
  ];
}

/** Running lanes first, oldest first so a lane keeps its place; then the finished, newest first. */
export function ordered(lanes: readonly Lane[]): Lane[] {
  return lanes.toSorted((a, b) => {
    if ((a.endedAt === null) !== (b.endedAt === null)) return a.endedAt === null ? -1 : 1;
    return a.endedAt === null ? a.startedAt - b.startedAt : (b.endedAt ?? 0) - (a.endedAt ?? 0);
  });
}
