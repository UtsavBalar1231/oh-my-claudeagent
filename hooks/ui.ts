import type {
  BoxHoverProps,
  BoxProps,
  ButtonProps,
  CodeProps,
  ElementConstructor,
  ElementTable,
  ImageProps,
  InputProps,
  LinkProps,
  MarkdownProps,
  RenderChildren,
  RenderElement,
  RenderNode,
  RenderSurface,
  Space,
  TextHoverProps,
  TextProps,
} from "claude-code";
import {
  isValidDiff,
  ON_SURFACE,
  type Paint,
  type Piece,
  rule,
  themeKey,
  type ThemeKey,
  TONE_KEYS,
} from "../src/core/visual.ts";
import { FRAME_MS, framesOf, GRID, type MascotSize, type MascotState, mascotOf, rasterCells, svgOf } from "../src/core/mascots.ts";
import type { GlyphTier, Glyphs } from "../src/core/ui-kit.ts";

type Keyed<P, K extends keyof P> = Omit<P, K> & { [Q in K]?: ThemeKey };
type TextColors = "color" | "backgroundColor";
type BoxColors = "borderColor" | "backgroundColor";

export type TextStyle = Omit<Keyed<TextProps, TextColors>, "hover"> & { hover?: Keyed<TextHoverProps, TextColors> };
type BoxStyle = Omit<Keyed<BoxProps, BoxColors>, "hover"> & { hover?: Keyed<BoxHoverProps, BoxColors> };
type ButtonStyle = Omit<ButtonProps, "hover"> & { hover?: Keyed<TextHoverProps, TextColors> };

// The engine's elements with every color prop narrowed to a theme key: an unknown key draws the
// default silently and an invalid color string refuses the whole tree, so a raw string must not compile.
export type Kit = {
  surface: RenderSurface;
  Box: ElementConstructor<BoxStyle>;
  Text: ElementConstructor<TextStyle>;
  Button: ElementConstructor<ButtonStyle>;
  Markdown: ElementConstructor<MarkdownProps>;
  Code: ElementConstructor<CodeProps>;
  Link: ElementConstructor<LinkProps>;
  Input?: ElementConstructor<InputProps>;
  /** A picture, on the terminal alone: pixels where the terminal draws them, its `alt` elsewhere. */
  Image?: ElementConstructor<ImageProps>;
  /** The agent's mascot, or null for an unknown agent or the ASCII tier. Mascot colors are fixed RGB, not theme keys. */
  mascot: (type: string, state: MascotState, key: string, frame: number, size?: MascotSize) => RenderElement | null;
};

// A remote surface draws four screen pixels to a mascot pixel.
const SVG_SCALE = 4;

// The engine completes every table, so the surface, not the table, says which element draws.
// Only a working mascot moves, unless the person prefers reduced motion, and on a remote surface it moves by its own SMIL loop, so those
// props never depend on `frame`: a redraw must not restart the loop.
function mascotIn(table: ElementTable, surface: RenderSurface, tier: GlyphTier, isStill: boolean, type: string, state: MascotState, key: string, frame: number, size: MascotSize): RenderElement | null {
  const name = mascotOf(type);
  if (name === undefined || tier === "ascii") return null;
  const frames = framesOf(name, state, size);
  const { width, height } = GRID[size];
  // Desktop rebuilds every site on any state write and reloads an interactive frame each time, so
  // a moving mascot would flash there; it draws as a still image instead.
  const isMoving = state === "working" && !isStill && surface !== "desktop";
  if (surface === "terminal") {
    const shown = frames[isMoving ? frame % frames.length : 0];
    return shown === undefined || !("Raster" in table) ? null : table.Raster({ key, columns: width, rows: height / 2, cells: rasterCells(shown) });
  }
  if (!("Svg" in table) || frames.length === 0) return null;
  return table.Svg({
    source: svgOf(frames, FRAME_MS, !isMoving),
    alt: `${name} ${state}`,
    width: width * SVG_SCALE,
    height: height * SVG_SCALE,
    ...(isMoving ? { isInteractive: true } : {}),
  });
}

const holdsDigit = (children: RenderChildren): boolean =>
  Array.isArray(children) ? children.some(holdsDigit) : typeof children === "string" && /\d/.test(children);

// The older `bold` is read as a semibold weight; a remote surface lines up the digits of a Text that holds any.
function typesetText(table: ElementTable, surface: RenderSurface): Kit["Text"] {
  return (props) => {
    const { bold, ...rest } = props;
    const isTabular = surface !== "terminal" && props.mono !== true && holdsDigit(props.children);
    return table.Text({ ...(bold === true ? { ...rest, weight: rest.weight ?? "semibold" } : props), ...(isTabular ? { tabular: true } : {}) });
  };
}

type KitOptions = { tier?: GlyphTier; isStill?: boolean };

// The engine completes every table, so a surface without an Input still hands out one that
// draws an empty fragment; the surface, not the table, says whether a field can be drawn.
export const kitOf = (table: ElementTable, surface: RenderSurface, { tier = "nerd", isStill = false }: KitOptions = {}): Kit => ({
  surface,
  Box: table.Box,
  Text: typesetText(table, surface),
  Button: table.Button,
  Markdown: table.Markdown,
  Code: table.Code,
  Link: table.Link,
  ...(surface !== "mobile" && "Input" in table ? { Input: table.Input } : {}),
  ...(surface === "terminal" && "Image" in table ? { Image: table.Image } : {}),
  mascot: (type, state, key, frame, size = "full") => mascotIn(table, surface, tier, isStill, type, state, key, frame, size),
});

const styleOf = ({ text: _text, ...style }: Piece): TextStyle => style;

/** Whether the surface lays the tree out in pixels and scrolls the pane itself, as every one but the terminal does. */
export const isRemote = (kit: Kit): boolean => kit.surface !== "terminal";

/** Whether the surface draws a Button's `Text` children, so one Button can be a whole row; VS Code and mobile draw only its label. */
export const hasRowButtons = (kit: Kit): boolean => kit.surface === "terminal" || kit.surface === "desktop";

/** A remote surface pads a native button on each side, about two cells wider than what it holds (seen on Desktop, 2.1.347). */
export const BUTTON_CHROME_CELLS = 2;

/** The gap between the rows of a remote surface. */
export const ROW_GAP: Space = "md";

/**
 * One row of styled spans cut at its end. Ink applies the outer Text's mode to every span inside it.
 * A remote surface styles each span on its own: one that wraps breaks the row at its spaces, and one
 * that truncates clips a lone glyph to an ellipsis. There the spans sit at their full width in a box
 * that does not shrink, and the row clips whatever runs past the pane.
 */
export function Run(kit: Kit, spans: readonly { style: TextStyle; text: string }[]): RenderElement {
  const face = isRemote(kit) ? ({ mono: true } as const) : {};
  const texts = spans.map(({ style, text }) => kit.Text({ ...style, ...face, children: [text] }));
  if (!isRemote(kit)) return kit.Text({ wrap: "truncate-end", children: texts });
  return kit.Box({ flexDirection: "row", overflow: "hidden", children: [kit.Box({ flexShrink: 0, children: [kit.Text({ ...face, children: texts })] })] });
}

export const Line = (kit: Kit, pieces: readonly Piece[]): RenderElement =>
  Run(kit, pieces.map((piece) => ({ style: styleOf(piece), text: piece.text })));

export const Rule = (
  kit: Kit,
  width: number,
  g: Glyphs,
  ascii: boolean,
  label?: string,
  tally?: { done: number; total: number },
): RenderElement => Line(kit, rule(width, g, ascii, label, tally));

// The engine's border styles: `classic` draws its corners and edges with `+`, `-` and `|`.
const border = (isAscii: boolean) => (isAscii ? "classic" : "round");

type CardSpec = {
  key: string;
  title: string | RenderElement;
  tone: Paint;
  isAscii: boolean;
  isRaised?: boolean;
  width?: number;
  children: readonly RenderElement[];
};

export function Card(kit: Kit, { key, title, tone, isAscii, isRaised = false, width, children }: CardSpec): RenderElement {
  return kit.Box({
    key,
    flexDirection: "column",
    borderStyle: border(isAscii),
    borderColor: themeKey(tone),
    paddingX: 1,
    ...(width === undefined ? {} : { width }),
    ...(isRaised ? { backgroundColor: TONE_KEYS.raised } : {}),
    children: [typeof title === "string" ? kit.Text({ bold: true, color: ON_SURFACE, wrap: "truncate-end", children: [title] }) : title, ...children],
  });
}

type PiecesSpec = { isFocused?: boolean; isDone?: boolean };
type RowSpec = PiecesSpec & { key: string; pieces: readonly Piece[] };

// Hovered or focused, a row's plain and muted text turns `text` so it reads on `selectionBg` in both
// themes; a chip keeps its style, and a mark in a state colour (a pass, a failure, an agent's glyph)
// keeps that colour, since the colour is what it says.
export function Pieces(kit: Kit, pieces: readonly Piece[], { isFocused = false, isDone = false }: PiecesSpec = {}): RenderElement {
  const style = (piece: Piece): TextStyle => {
    if (piece.backgroundColor !== undefined) return styleOf(piece);
    const isMarked = !isDone && piece.color !== undefined && piece.color !== TONE_KEYS.muted;
    if (isFocused) return isMarked ? { ...styleOf(piece), bold: true } : { color: ON_SURFACE, bold: true };
    if (isMarked) return styleOf(piece);
    return { ...(isDone ? { color: TONE_KEYS.muted } : styleOf(piece)), hover: { color: ON_SURFACE } };
  };
  return Run(kit, pieces.map((piece) => ({ style: style(piece), text: piece.text })));
}

export function Row(kit: Kit, { key, pieces, isFocused = false, isDone = false }: RowSpec): RenderElement {
  return kit.Box({
    key,
    flexDirection: "row",
    hover: { backgroundColor: TONE_KEYS.focus },
    ...(isFocused ? { backgroundColor: TONE_KEYS.focus } : {}),
    children: [Pieces(kit, pieces, { isFocused, isDone })],
  });
}

type ScopedCardSpec = {
  key: string;
  scope: string;
  title: string;
  tone: Paint;
  isAscii: boolean;
  lines: readonly RenderElement[];
  top: number;
  left: number;
  width: number;
};

/**
 * A card revealed while any element drawn with the same hover `scope` is under the pointer.
 * An absolute Box paints over only the rows before it, so a card that must cover the rows after
 * its anchor is drawn after them, at the end of the tree, and placed by its offsets.
 */
export function ScopedCard(kit: Kit, { key, scope, title, tone, isAscii, lines, top, left, width }: ScopedCardSpec): RenderElement {
  return kit.Box({
    key,
    position: "absolute",
    top,
    left,
    width,
    display: "none",
    hover: { display: "flex", scope },
    flexDirection: "column",
    borderStyle: border(isAscii),
    borderColor: themeKey(tone),
    backgroundColor: TONE_KEYS.raised,
    paddingX: 1,
    children: [kit.Text({ bold: true, color: ON_SURFACE, wrap: "truncate-end", children: [title] }), ...lines],
  });
}

type CodeSpec = { source: string; language?: string; isDiff?: boolean };

export function CodeBlock(kit: Kit, { source, language, isDiff = false }: CodeSpec): RenderElement {
  return kit.Code({
    source,
    ...(isDiff && isValidDiff(source) ? { format: "diff" as const } : language === undefined ? {} : { language }),
  });
}

type FieldSpec = {
  key: string;
  label: string;
  placeholder: string;
  value: string;
  onInput?: (value: string) => void;
  onSubmit: (value: string) => void;
  autoFocus?: true;
};

/** An Input where the surface draws one; elsewhere the current value as text. */
export function Field(kit: Kit, { key, label, placeholder, value, onInput, onSubmit, autoFocus }: FieldSpec): RenderElement {
  if (kit.Input === undefined) {
    return kit.Text({ wrap: "truncate-end", children: [label, value === "" ? kit.Text({ dimColor: true, children: [placeholder] }) : value] });
  }
  return kit.Input({
    key,
    label,
    placeholder,
    value,
    ...(onInput === undefined ? {} : { onInput }),
    ...(autoFocus === undefined ? {} : { autoFocus }),
    onSubmit,
  });
}

type TreeSize = { nodes: number; chars: number; depth: number };

// Desktop refuses a whole tree from 2,000 nodes, 262,144 characters or 32 levels (its renderer,
// 2.31226.1). The margins leave room for the Text the engine wraps around a Box's bare strings.
const DRAWABLE: TreeSize = { nodes: 1_800, chars: 250_000, depth: 30 };

const charsIn = (props: object | undefined): number =>
  Object.entries(props ?? {}).reduce((sum, [key, value]) => sum + key.length + (typeof value === "string" ? value.length : 0), 0);

/** A tree's size as Desktop counts it: each element and string a node, string props and strings as characters. */
export function sizeOf(node: RenderNode): TreeSize {
  if (typeof node === "string") return { nodes: 1, chars: node.length, depth: 1 };
  const children = ("children" in node ? node.children : undefined) ?? [];
  return children.map(sizeOf).reduce(
    (sum, child) => ({ nodes: sum.nodes + child.nodes, chars: sum.chars + child.chars, depth: Math.max(sum.depth, child.depth + 1) }),
    { nodes: 1, chars: charsIn("props" in node ? node.props : undefined), depth: 1 },
  );
}

export const isDrawable = ({ nodes, chars, depth }: TreeSize): boolean => nodes < DRAWABLE.nodes && chars < DRAWABLE.chars && depth < DRAWABLE.depth;

const textOf = (node: RenderNode): string =>
  typeof node === "string" ? node : node.type === "Text" ? (node.children ?? []).map(textOf).join("") : "";
const numberOf = (value: unknown): number => (typeof value === "number" ? value : 0);

/**
 * The fewest rows a tree can take once drawn: a Text, Link or Markdown that wraps counts one row,
 * code one per line, and a Box out of the flow none, so a tree this tall at least is never shorter.
 */
export function rowsAtLeast(node: RenderNode): number {
  if (typeof node === "string") return node === "" ? 0 : 1;
  switch (node.type) {
    case "Text":
      return textOf(node) === "" ? 0 : 1;
    case "Markdown":
      return node.props.text.trim() === "" ? 0 : 1;
    case "Code":
      return node.props.source.split("\n").length;
    case "Raster":
      return node.props.rows;
    case "Button":
    case "Input":
    case "Select":
    case "Link":
      return 1;
    case "Box": {
      const props = node.props ?? {};
      if (props["display"] === "none" || props["position"] === "absolute") return 0;
      const rows = (node.children ?? []).map(rowsAtLeast);
      const isRow = props["flexDirection"] !== "column";
      const gap = numberOf(props["rowGap"] ?? props["gap"]);
      const inner = isRow ? Math.max(0, ...rows) : rows.reduce((sum, height) => sum + height, 0) + gap * Math.max(0, rows.length - 1);
      const border = typeof props["borderStyle"] === "string" ? 2 : 0;
      return Math.max(inner + border, numberOf(props["minHeight"]), numberOf(props["height"]));
    }
    default:
      return 0;
  }
}
