import type { RenderElement, UiPressArgument } from "claude-code";
import { COLUMN_GAP, displayWidth, fitEnd, type Glyphs } from "../src/core/ui-kit.ts";
import { fitPieces, ON_SURFACE, type Piece, piecesWidth, TONE_KEYS } from "../src/core/visual.ts";
import { blanks, buttonRow, type View } from "./pane.ts";
import { GUTTER, ScrollRegion, type Unit } from "./regions.ts";
import { BUTTON_CHROME_CELLS, hasRowButtons, isRemote, Line, Pieces } from "./ui.ts";

export const muted = (text: string): Piece => ({ text, color: TONE_KEYS.muted });
export const spaces = (cells: number): Piece => ({ text: " ".repeat(Math.max(0, cells)) });
export const label = (text: string): Piece => ({ text, color: ON_SURFACE, bold: true });

/** A section's heading, exactly `width` cells: its label, then the rule, then a muted tail such as a count or a key. */
export function sectionPieces(g: Glyphs, width: number, head: readonly Piece[], tail = ""): Piece[] {
  const end: Piece[] = tail === "" ? [] : [muted(` ${tail} `), muted(g.rule)];
  const shown = fitPieces(head, Math.max(0, width - piecesWidth(end) - 2), g.ellipsis);
  return [...shown, { text: " " }, muted(g.rule.repeat(Math.max(0, width - piecesWidth(shown) - 1 - piecesWidth(end)))), ...end];
}

export const Section = (view: View, text: string, tail = "", width = view.width): RenderElement =>
  Line(view.kit, sectionPieces(view.g, width, [label(text)], tail));

type PressSpec = {
  key: string;
  label: string;
  lead?: readonly Piece[];
  body: readonly Piece[];
  aside?: readonly Piece[];
  isCurrent?: boolean;
  onPress: () => unknown;
};

/**
 * One pressable row. On the terminal it is a card Button, whose focus is a bar in the pane's gutter, over
 * a Box that fills with the focus color while the row is the current one or under the pointer. Desktop
 * sets the pieces on its monospaced cell, padded as on the terminal, and draws its own hover and focus;
 * VS Code and mobile draw only a Button's label, so there the label is the Button.
 */
export function pressRow(view: View, spec: PressSpec): RenderElement {
  const { kit } = view;
  const { key, lead = [], body, aside = [], isCurrent = false } = spec;
  const onPress = view.press(spec.onPress);
  if (!hasRowButtons(kit)) {
    const text = (pieces: readonly Piece[]) => pieces.filter((piece) => piece.text.trim() !== "").map(({ text: value, ...style }) => kit.Text({ ...style, children: [value] }));
    return kit.Box({
      key: `line-${key}`,
      flexDirection: "row",
      columnGap: 1,
      children: [...text(lead), kit.Button({ key, label: spec.label, plain: true, onPress }), kit.Box({ flexGrow: 1 }), ...text(aside)],
    });
  }
  const pieces = [...lead, ...body, ...aside];
  if (isRemote(kit)) {
    const children = pieces.filter((piece) => piece.text !== "").map(({ text, ...style }) => kit.Text({ ...style, mono: true, children: [text] }));
    return kit.Box({ key: `line-${key}`, flexDirection: "column", children: [kit.Button({ key, label: spec.label, plain: true, onPress, children })] });
  }
  const cells = kit.Box({
    key: `cells-${key}`,
    hover: { backgroundColor: TONE_KEYS.focus },
    ...(isCurrent ? { backgroundColor: TONE_KEYS.focus } : {}),
    children: [Pieces(kit, pieces, { isFocused: isCurrent })],
  });
  return kit.Box({
    key: `line-${key}`,
    marginLeft: -GUTTER,
    children: [kit.Button({ key, label: spec.label, plain: true, ...(isCurrent ? { autoFocus: true } : {}), onPress, children: [cells] })],
  });
}

type BlockSpec = { key: string; label: string; width: number; isFirst: boolean; lines: readonly (readonly Piece[])[]; onPress: () => unknown };

/** Several rows that press as one: a card whose bar runs down its left edge while it holds the focus, in a column of its own before `width`. */
export function pressBlock(view: View, { key, label: name, width, isFirst, lines, onPress }: BlockSpec): RenderElement {
  const { kit } = view;
  const rows = lines.map((line) => Line(kit, line));
  const focus = isFirst ? ({ autoFocus: true } as const) : {};
  if (hasRowButtons(kit)) return kit.Button({ key, label: name, plain: true, ...focus, onPress: view.press(onPress), children: [kit.Box({ key: `cells-${key}`, width, flexDirection: "column", children: rows })] });
  const [head, ...rest] = rows;
  return kit.Box({ flexDirection: "column", width, children: [kit.Button({ key, label: name, plain: true, ...focus, onPress: view.press(onPress) }), ...(head === undefined ? [] : rest)] });
}

/** The cells a pressable row's pieces fill: Desktop pads the row's Button on each side. */
export const rowCells = ({ kit, width }: Pick<View, "kit" | "width">): number => width - (isRemote(kit) && hasRowButtons(kit) ? BUTTON_CHROME_CELLS : 0);

export const blankUnit = ({ kit }: View): Unit => ({ element: kit.Text({ children: [" "] }), rows: 1 });

/** Units one after another with a blank row between the parts that hold any. */
export const spaced = (view: View, parts: readonly (readonly Unit[])[]): Unit[] =>
  parts.filter((part) => part.length > 0).flatMap((part, index) => (index === 0 ? part : [blankUnit(view), ...part]));

export type Key = { hotkey: string; label: string; short?: string; work: (press: UiPressArgument) => unknown; isOff?: boolean };

const KEY_GAP = 2;

/**
 * The keys that act here, on one row, and at its right edge a muted status. Out of room, the labels go
 * short, then the status loses its last part at a time, then the last keys go.
 */
export function Keys(view: View, key: string, keys: readonly Key[], status: readonly string[] = []): RenderElement {
  const { kit, g, width } = view;
  const across = (shown: readonly Key[], isShort: boolean) =>
    shown.reduce((sum, one) => sum + displayWidth(`${one.hotkey}: ${isShort ? (one.short ?? one.label) : one.label}`), 0) + KEY_GAP * Math.max(0, shown.length - 1);
  const join = (count: number) => status.slice(0, count).join(` ${g.dot} `);
  const options = [status.length, ...status.map((_, at) => status.length - 1 - at)].flatMap((count) => [false, true].map((isShort) => ({ count, isShort, shown: keys })));
  const fewer = keys.map((_, at) => ({ count: 0, isShort: true, shown: keys.slice(0, keys.length - 1 - at) }));
  const { count, isShort, shown } =
    [...options, ...fewer].find((one) => across(one.shown, one.isShort) + (one.count === 0 ? 0 : KEY_GAP + displayWidth(join(one.count))) <= width) ?? { count: 0, isShort: true, shown: [] };
  const buttons = shown.map(({ hotkey, label: long, short, work, isOff }) =>
    kit.Button({ key: hotkey, hotkey, label: isShort ? (short ?? long) : long, plain: true, ...(isOff === true ? { dimColor: true } : {}), onPress: view.press(work) }),
  );
  const text = join(count);
  if (text === "") return kit.Box({ key, flexDirection: "row", columnGap: KEY_GAP, ...buttonRow(view), children: buttons });
  const pad = isRemote(kit) || buttons.length === 0 ? 0 : width - across(shown, isShort) - displayWidth(text) - KEY_GAP;
  return kit.Box({ key, flexDirection: "row", columnGap: KEY_GAP, ...buttonRow(view), children: [...buttons, Line(kit, [muted(`${" ".repeat(Math.max(0, pad))}${fitEnd(text, width, g.ellipsis)}`)])] });
}

/** Two texts on one row, the second at its right edge; the first is cut to leave it whole. */
export function sides(left: readonly Piece[], right: readonly Piece[], width: number, ellipsis: string): Piece[] {
  const end = piecesWidth(right);
  const shown = fitPieces(left, Math.max(0, width - end - (end === 0 ? 0 : COLUMN_GAP)), ellipsis);
  return [...shown, spaces(width - piecesWidth(shown) - end), ...right];
}

type PageSpec = { key: string; head: readonly RenderElement[]; headRows?: number; units: readonly Unit[]; keys: readonly RenderElement[] };

/**
 * A page: its head, a body that scrolls in the rows between, and its keys on the pane's last row. A
 * remote surface scrolls the whole page, so its keys sit under the head rather than below a long body.
 */
export function Page(view: View, { key, head, headRows = head.length, units, keys }: PageSpec): RenderElement[] {
  const { kit, g, width, layout } = view;
  const isRemoteDrawing = isRemote(kit);
  const height = Math.max(1, view.rows - headRows - keys.length);
  const used = units.reduce((sum, unit) => sum + unit.rows, 0);
  const body = units.length === 0 ? [] : [ScrollRegion({ kit, g, key, left: 0, top: headRows, width, height, units, layout })];
  if (isRemoteDrawing) return [...head, ...keys, ...body];
  return [...head, ...body, ...blanks(view, height - used), ...keys];
}
