import { displayWidth, fitEnd, type Glyphs, glyphs, wrapText } from "./ui-kit.ts";
import { omcaAgentName } from "./agent-type.ts";

// Every key here draws its theme's value for a mod, measured on 2.1.288 under a custom theme and
// the built-in light theme. `link`, `thinking` and `messageActionsBackground` draw nothing for a
// mod, and one invalid color string refuses the whole pane tree, so colors come only from here.
export const THEME_KEYS = [
  "claude",
  "claudeShimmer",
  "text",
  "inverseText",
  "inactive",
  "inactiveShimmer",
  "subtle",
  "suggestion",
  "permission",
  "permissionShimmer",
  "remember",
  "success",
  "error",
  "warning",
  "warningShimmer",
  "merged",
  "promptBorder",
  "promptBorderShimmer",
  "planMode",
  "autoAccept",
  "bashBorder",
  "ide",
  "fastMode",
  "fastModeShimmer",
  "diffAdded",
  "diffAddedWord",
  "diffAddedDimmed",
  "diffRemoved",
  "diffRemovedWord",
  "diffRemovedDimmed",
  "userMessageBackground",
  "userMessageBackgroundHover",
  "bashMessageBackgroundColor",
  "memoryBackgroundColor",
  "selectionBg",
  "rate_limit_fill",
  "rate_limit_empty",
  "briefLabelYou",
  "briefLabelClaude",
  "red_FOR_SUBAGENTS_ONLY",
  "blue_FOR_SUBAGENTS_ONLY",
  "green_FOR_SUBAGENTS_ONLY",
  "yellow_FOR_SUBAGENTS_ONLY",
  "purple_FOR_SUBAGENTS_ONLY",
  "orange_FOR_SUBAGENTS_ONLY",
  "pink_FOR_SUBAGENTS_ONLY",
  "cyan_FOR_SUBAGENTS_ONLY",
  "rainbow_red",
  "rainbow_red_shimmer",
  "rainbow_orange",
  "rainbow_orange_shimmer",
  "rainbow_yellow",
  "rainbow_yellow_shimmer",
  "rainbow_green",
  "rainbow_green_shimmer",
  "rainbow_blue",
  "rainbow_blue_shimmer",
  "rainbow_indigo",
  "rainbow_indigo_shimmer",
  "rainbow_violet",
  "rainbow_violet_shimmer",
] as const;

export type ThemeKey = (typeof THEME_KEYS)[number];

export const TONE_KEYS = {
  ok: "success",
  fail: "error",
  warn: "warning",
  active: "claude",
  shimmer: "claudeShimmer",
  info: "permission",
  plan: "planMode",
  muted: "inactive",
  rule: "subtle",
  focus: "selectionBg",
  raised: "userMessageBackground",
  // `rate_limit_empty` draws #272f6f in the light theme, 11:1 on the pane, so an empty track read as filled.
  track: "subtle",
} as const satisfies Record<string, ThemeKey>;

export type Tone = keyof typeof TONE_KEYS;
export type Paint = Tone | ThemeKey;

const isTone = (paint: Paint): paint is Tone => Object.hasOwn(TONE_KEYS, paint);

export const themeKey = (paint: Paint): ThemeKey => (isTone(paint) ? TONE_KEYS[paint] : paint);

export const AGENT_KEYS = {
  red: "red_FOR_SUBAGENTS_ONLY",
  blue: "blue_FOR_SUBAGENTS_ONLY",
  green: "green_FOR_SUBAGENTS_ONLY",
  yellow: "yellow_FOR_SUBAGENTS_ONLY",
  purple: "purple_FOR_SUBAGENTS_ONLY",
  orange: "orange_FOR_SUBAGENTS_ONLY",
  pink: "pink_FOR_SUBAGENTS_ONLY",
  cyan: "cyan_FOR_SUBAGENTS_ONLY",
} as const satisfies Record<string, ThemeKey>;

export type AgentColor = keyof typeof AGENT_KEYS;

// The `color` of each agents/*.md, so an agent draws in the color the transcript gives it.
export const ROSTER: Readonly<Record<string, AgentColor>> = {
  analyzer: "yellow",
  architect: "purple",
  "build-fixer": "yellow",
  executor: "green",
  explorer: "blue",
  orchestrator: "purple",
  planner: "cyan",
  researcher: "orange",
  reviewer: "red",
  viewer: "pink",
};

export function agentKey(type: string): ThemeKey {
  const name = omcaAgentName(type);
  const color = name !== undefined && Object.hasOwn(ROSTER, name) ? ROSTER[name] : undefined;
  return color === undefined ? TONE_KEYS.muted : AGENT_KEYS[color];
}

export type Piece = {
  text: string;
  color?: ThemeKey;
  backgroundColor?: ThemeKey;
  bold?: true;
  italic?: true;
  underline?: true;
  strikethrough?: true;
  dimColor?: true;
};

export const piecesWidth = (pieces: readonly { text: string }[]): number => pieces.reduce((sum, piece) => sum + displayWidth(piece.text), 0);

// Chip text is `inverseText` on a solid tone, the only chip pairing that reads in both themes;
// tint keys such as `diffAdded` measure 1.5 to 3.0 under text in the light theme.
export const CHIP_TONES = ["ok", "fail", "warn", "active", "info", "muted"] as const;
export type ChipTone = (typeof CHIP_TONES)[number];
const CHIP_TEXT: ThemeKey = "inverseText";
const CHIP_MAX = 12;
export const ON_SURFACE: ThemeKey = "text";

export type Pair = { fg: ThemeKey; bg: ThemeKey; isShortBold: boolean };

export const DRAWN_PAIRS: readonly Pair[] = [
  ...CHIP_TONES.map((tone) => ({ fg: CHIP_TEXT, bg: TONE_KEYS[tone], isShortBold: true })),
  { fg: ON_SURFACE, bg: TONE_KEYS.raised, isShortBold: false },
  { fg: ON_SURFACE, bg: TONE_KEYS.focus, isShortBold: false },
];

// A label that carries no state, such as an evidence type, is `text` on the raised surface: on
// `selectionBg` a column of them read as the focused row.
export type ChipKind = ChipTone | "neutral";

export function chip(label: string, kind: ChipKind, ascii: boolean): Piece {
  const text = fitEnd(label, CHIP_MAX, ascii ? "..." : "…");
  const colors = kind === "neutral" ? { color: ON_SURFACE, backgroundColor: TONE_KEYS.raised } : { color: CHIP_TEXT, backgroundColor: TONE_KEYS[kind] };
  return { text: ascii ? `[${text}]` : ` ${text} `, ...colors, bold: true };
}

export type Level = "ok" | "warn" | "fail" | "info";

export function levelMark(level: Level, g: Glyphs): { glyph: string; color: ThemeKey } {
  switch (level) {
    case "ok":
      return { glyph: g.check, color: TONE_KEYS.ok };
    case "warn":
      return { glyph: g.warn, color: TONE_KEYS.warn };
    case "fail":
      return { glyph: g.cross, color: TONE_KEYS.fail };
    case "info":
      return { glyph: g.info, color: TONE_KEYS.muted };
  }
}

export type ViewState<T> =
  | { kind: "loading" }
  | { kind: "error"; reason: string }
  | { kind: "empty" }
  | { kind: "populated"; value: T };

export type Notice = { text: string; color: ThemeKey; isDim: boolean };

export function notice(
  state: Exclude<ViewState<unknown>, { kind: "populated" }>,
  words: { loading: string; empty: string },
  g: Glyphs,
  width: number,
): Notice {
  switch (state.kind) {
    case "loading":
      return { text: fitEnd(`${words.loading}${g.ellipsis}`, width, g.ellipsis), color: TONE_KEYS.muted, isDim: true };
    case "empty":
      return { text: fitEnd(words.empty, width, g.ellipsis), color: TONE_KEYS.muted, isDim: true };
    case "error":
      return { text: fitEnd(`${g.cross} ${state.reason}`, width, g.ellipsis), color: TONE_KEYS.fail, isDim: false };
  }
}

/** The pieces cut to `width` cells: the one that crosses the edge ends in the ellipsis, the rest are dropped. */
export function fitPieces(pieces: readonly Piece[], width: number, ellipsis: string): Piece[] {
  const out: Piece[] = [];
  let used = 0;
  for (const [index, piece] of pieces.entries()) {
    const cells = displayWidth(piece.text);
    const rest = piecesWidth(pieces.slice(index + 1));
    if (used + cells + rest <= width) return [...out, ...pieces.slice(index)];
    if (used + cells >= width) {
      // The trailing space makes a piece that exactly fills the room still end in the ellipsis.
      const text = fitEnd(rest > 0 ? `${piece.text} ` : piece.text, width - used, ellipsis);
      return text === "" ? out : [...out, { ...piece, text }];
    }
    out.push(piece);
    used += cells;
  }
  return out;
}

const isSameStyle = (a: Piece, b: Piece): boolean =>
  a.color === b.color &&
  a.backgroundColor === b.backgroundColor &&
  a.bold === b.bold &&
  a.italic === b.italic &&
  a.underline === b.underline &&
  a.strikethrough === b.strikethrough &&
  a.dimColor === b.dimColor;

/** Adjacent pieces of one style joined, and empty ones dropped. */
export function mergePieces(pieces: readonly Piece[]): Piece[] {
  const out: Piece[] = [];
  for (const piece of pieces) {
    const last = out.at(-1);
    if (piece.text === "") continue;
    if (last !== undefined && isSameStyle(last, piece)) out[out.length - 1] = { ...last, text: last.text + piece.text };
    else out.push(piece);
  }
  return out;
}

/** The pieces wrapped at spaces into lines of at most `width` cells; a word keeps its piece's style, and the spaces between words carry none. */
export function wrapPieces(pieces: readonly Piece[], width: number): Piece[][] {
  const room = Math.max(1, width);
  const lines: Piece[][] = [];
  let line: Piece[] = [];
  let used = 0;
  let isSpaced = false;
  const breakLine = () => {
    if (line.length > 0) lines.push(mergePieces(line));
    line = [];
    used = 0;
  };
  for (const piece of pieces) {
    for (const token of piece.text.split(/(\s+)/)) {
      if (token === "") continue;
      if (/^\s+$/.test(token)) {
        isSpaced = used > 0;
        continue;
      }
      if (used > 0 && used + (isSpaced ? 1 : 0) + displayWidth(token) > room) breakLine();
      else if (isSpaced) {
        line.push({ text: " " });
        used += 1;
      }
      isSpaced = false;
      for (const part of displayWidth(token) > room ? wrapText(token, room) : [token]) {
        if (used > 0 && used + displayWidth(part) > room) breakLine();
        line.push({ ...piece, text: part });
        used += displayWidth(part);
      }
    }
  }
  breakLine();
  return lines;
}

/** One cell per value, scaled from zero to the largest value. */
const EIGHTH_ROWS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"] as const;

/** Values as columns `height` rows tall, one cell wide and one apart, the largest filling the height; a value above none is never blank. */
export function columnRows(values: readonly { value: number; color: ThemeKey }[], height: number, ascii: boolean): Piece[][] {
  const top = Math.max(0, ...values.map(({ value }) => value));
  const eighths = values.map(({ value }) => (top <= 0 || value <= 0 ? 0 : Math.max(1, Math.round((value / top) * height * 8))));
  return Array.from({ length: height }, (_, at) => {
    const below = (height - 1 - at) * 8;
    return values.flatMap(({ color }, index): Piece[] => {
      const level = Math.min(8, Math.max(0, (eighths[index] ?? 0) - below));
      const cell = level === 0 ? " " : ascii ? (level > 4 ? "#" : ".") : (EIGHTH_ROWS[level - 1] ?? " ");
      return [...(index === 0 ? [] : [{ text: " " }]), { text: cell, color }];
    });
  });
}

export type WidthTier = "page" | "inline" | "split";

// The narrowest bodies where a master list and its detail both fit side by side, and where a
// row's detail fits beneath it. A dock takes at most 45% of the terminal (measured:
// a 51-column body at 120 columns, 87 at 200), so a dock reaches the split from about 207 columns.
const SPLIT_FROM = 90;
const INLINE_FROM = 56;

export function widthTier(bodyColumns: number): WidthTier {
  if (bodyColumns >= SPLIT_FROM) return "split";
  return bodyColumns >= INLINE_FROM ? "inline" : "page";
}

const HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;
const DIFF_HEADER = /^(?:diff |index |--- |\+\+\+ |new file mode |deleted file mode |similarity |rename )/;

/**
 * True when every hunk's line counts match its header. The engine draws a mismatched diff as
 * plain code and posts a transcript row about it, so only a valid diff is drawn as a diff.
 */
export function isValidDiff(source: string): boolean {
  const lines = source.endsWith("\n") ? source.slice(0, -1).split("\n") : source.split("\n");
  let old = 0;
  let next = 0;
  let hunks = 0;
  for (const line of lines) {
    const header = HUNK.exec(line);
    if (header !== null) {
      if (old !== 0 || next !== 0) return false;
      old = Number(header[1] ?? 1);
      next = Number(header[2] ?? 1);
      hunks += 1;
      continue;
    }
    if (hunks === 0) {
      if (!DIFF_HEADER.test(line)) return false;
      continue;
    }
    if (line.startsWith("\\")) continue;
    if (old === 0 && next === 0 && DIFF_HEADER.test(line)) continue;
    const mark = line[0];
    if (mark === " " || line === "") {
      old -= 1;
      next -= 1;
    } else if (mark === "-") {
      old -= 1;
    } else if (mark === "+") {
      next -= 1;
    } else {
      return false;
    }
    if (old < 0 || next < 0) return false;
  }
  return hunks > 0 && old === 0 && next === 0;
}

const SECRETS: readonly { pattern: RegExp; keep?: (match: string, ...groups: string[]) => string }[] = [
  { pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|[\s\S]*$)/g },
  {
    pattern: /(?<![A-Za-z0-9])([A-Za-z0-9_-]*(?:password|passwd|token|secret|api_key))(\s*=\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s"'`&;,‹]+)/gi,
    keep: (_match, key = "", equals = "") => `${key}${equals}`,
  },
  { pattern: /\b([Bb]earer\s+)[A-Za-z0-9._~+/-]{8,}=*/g, keep: (_match, word = "") => word },
  { pattern: /\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s/@]+(?=@)/gi, keep: (_match, user = "") => user },
  { pattern: /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}/g },
  { pattern: /(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/g },
  { pattern: /(?<![A-Za-z0-9])xox[abpr]-[A-Za-z0-9-]{10,}/g },
  { pattern: /(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}(?![A-Za-z0-9])/g },
  { pattern: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35}/g },
  { pattern: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
];

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Masks secrets and shortens the home directory to `~`; `masked` counts the secrets only. */
export function redact(text: string, home: string, mask = glyphs("unicode").mask): { text: string; masked: number } {
  let masked = 0;
  let out = text;
  for (const { pattern, keep } of SECRETS) {
    out = out.replace(pattern, (match: string, ...groups: unknown[]) => {
      masked += 1;
      return `${keep === undefined ? "" : keep(match, ...groups.filter((group): group is string => typeof group === "string"))}${mask}`;
    });
  }
  const root = home.replace(/[\\/]+$/, "");
  if (root !== "") out = out.replace(new RegExp(`(?<![\\w.-])${escaped(root)}(?![\\w.-])`, "g"), "~");
  return { text: out, masked };
}
