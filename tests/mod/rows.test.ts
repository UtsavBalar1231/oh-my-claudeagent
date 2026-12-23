import type { On, RenderElement, RenderSurface } from "claude-code";
import { type Engine, expect } from "claude-code/testing";
import { displayWidth, glyphs } from "../../src/core/ui-kit.ts";
import { type View } from "../../hooks/pane.ts";
import { newLayout, type Unit } from "../../hooks/regions.ts";
import { type Key, Keys, Page, pressRow, Section } from "../../hooks/rows.ts";
import { kitOf, rowsAtLeast } from "../../hooks/ui.ts";
import { test } from "./kit.ts";
import { childrenOf, isNode, type Node, PLUGIN, textOf } from "./world.ts";

type Draw = (view: View) => RenderElement;
type Spec = { width?: number; rows?: number; surface?: RenderSurface };

// A test registers its hooks before its first engine call, so one gallery serves every drawing.
function gallery($: Engine, on: On) {
  let draw: Draw = (view) => view.kit.Text({ children: [""] });
  let width = 40;
  let rows = 20;
  on("ui.render", { component: "Pane", requestId: "gallery" }, (engine, e) =>
    draw({ kit: kitOf(engine.ui.resolve(e), e.surface), g: glyphs("unicode"), width, rows, layout: newLayout(0, 0), press: (work) => async (pressed) => void (await work(pressed)) } as View),
  );
  const mount = async (next: Draw, spec: Spec = {}) => {
    draw = next;
    width = spec.width ?? 40;
    rows = spec.rows ?? 20;
    return $.ui.mount({
      plugin: PLUGIN,
      surface: spec.surface ?? "terminal",
      component: "Pane",
      requestId: "gallery",
      viewport: { columns: 120, rows: 40 },
      props: { title: "Gallery", isFocused: true, bodyColumns: 120, placement: "dock", scroll: { offset: 0, bodyRows: 36 }, view: {} },
    });
  };
  const drawn = async (next: Draw, spec?: Spec) => {
    const ui = await mount(next, spec);
    const tree = await ui.drawn();
    await ui.unmount();
    return tree as unknown as Node;
  };
  return Object.assign(drawn, { mount });
}

const work = () => undefined;
const KEYS: readonly Key[] = [
  { hotkey: "b", label: "Back", work },
  { hotkey: "n", label: "Next", work },
  { hotkey: "p", label: "Previous", short: "Prev", work },
  { hotkey: "v", label: "Transcript", short: "View", work },
];
const STATUS = ["2 working", "1 finished", "5k tokens"];

const LONG = "b: Back  n: Next  p: Previous  v: Transcript";
const SHORT = "b: Back  n: Next  p: Prev  v: View";
const parts = (count: number) => STATUS.slice(0, count).join(" · ");

test("out of room a key row shortens its labels, then drops the status's last part, then its last keys", async ($, on) => {
  const drawn = gallery($, on);
  const row = async (width: number) => textOf(await drawn((view) => Keys(view, "keys", KEYS, STATUS), { width }));
  const withStatus = (keys: string, count: number, width: number) => `${keys}  ${parts(count).padStart(width - keys.length - 2)}`;

  for (const [width, keys, count] of [
    [80, LONG, 3],
    [79, SHORT, 3],
    [70, SHORT, 3],
    [69, LONG, 2],
    [68, LONG, 2],
    [67, SHORT, 2],
    [58, SHORT, 2],
    [57, LONG, 1],
    [55, LONG, 1],
    [54, SHORT, 1],
    [45, SHORT, 1],
  ] as const) {
    expect(await row(width), `width ${width}`).toBe(withStatus(keys, count, width));
  }
  expect(await row(44)).toBe(LONG);
  expect(await row(43)).toBe(SHORT);
  expect(await row(34)).toBe(SHORT);
  expect(await row(33)).toBe("b: Back  n: Next  p: Prev");
  expect(await row(24)).toBe("b: Back  n: Next");
  expect(await row(15)).toBe("b: Back");
  expect(await row(7)).toBe("b: Back");
  expect(await row(6)).toBe("");
});

test("a key row never runs past its width, from 10 columns to 120", async ($, on) => {
  const drawn = gallery($, on);
  for (let width = 10; width <= 120; width += 1) {
    const row = textOf(await drawn((view) => Keys(view, "keys", KEYS, STATUS), { width }));
    expect(displayWidth(row), `width ${width}`).toBeLessThanOrEqual(width);
  }
});

test("a key that is off is dimmed and every other presses its work", async ($, on) => {
  const drawn = gallery($, on);
  let pressed = 0;
  const ui = await drawn.mount((view) => Keys(view, "keys", [{ hotkey: "n", label: "Next", isOff: true, work: () => undefined }, { hotkey: "b", label: "Back", work: () => (pressed += 1) }]));

  expect([(await ui.find({ key: "n" }))?.props["dimColor"], (await ui.find({ key: "b" }))?.props["dimColor"]]).toEqual([true, undefined]);
  await ui.press({ plugin: "test", key: "b" });
  expect(pressed).toBe(1);
  await ui.unmount();
});

test("on desktop a key row wraps its buttons and sets its status after them unpadded", async ($, on) => {
  const drawn = gallery($, on);
  const row = await drawn((view) => Keys(view, "keys", KEYS, STATUS), { width: 100, surface: "desktop" });

  expect([row.props?.["flexWrap"], row.props?.["rowGap"]]).toEqual(["wrap", "md"]);
  expect(textOf(row)).toBe(`${LONG}  ${parts(3)}`);
});

const lines = (count: number) => (view: View): Unit[] => Array.from({ length: count }, (_, n) => ({ element: view.kit.Text({ children: [`line ${n + 1}`] }), rows: 1 }));

const page = (units: (view: View) => Unit[]) => (view: View) =>
  view.kit.Box({
    flexDirection: "column",
    children: Page(view, { key: "body", head: [view.kit.Text({ children: ["head"] })], units: units(view), keys: [Keys(view, "keys", KEYS)] }),
  });

test("a page fills the pane's rows with its keys on the last one, whether its body is empty, short or scrolls", async ($, on) => {
  const drawn = gallery($, on);
  for (const count of [0, 2, 30]) {
    const tree = await drawn(page(lines(count)), { rows: 10 });
    const last = childrenOf(tree).at(-1) as Node;
    expect([count, rowsAtLeast(tree as never), last.props?.["key"]]).toEqual([count, 10, "keys"]);
  }
  const long = await drawn(page(lines(30)), { rows: 10 });
  const body = childrenOf(long)[1] as Node;
  expect([body.props?.["key"], body.props?.["height"]]).toEqual(["body", 8]);
});

test("on desktop a page keeps its keys under the head, above a body the surface scrolls", async ($, on) => {
  const drawn = gallery($, on);
  const tree = await drawn(page(lines(30)), { rows: 10, surface: "desktop" });
  const keys = childrenOf(tree).map((child) => (isNode(child) ? child.props?.["key"] : undefined));

  expect(keys).toEqual([undefined, "keys", "body"]);
  expect(childrenOf(childrenOf(tree)[2] as Node)).toHaveLength(30);
});

test("a section's heading is its width exactly, its tail at the right edge", async ($, on) => {
  const drawn = gallery($, on);
  expect(textOf(await drawn((view) => Section(view, "Tasks"), { width: 16 }))).toBe("Tasks ──────────");
  expect(textOf(await drawn((view) => Section(view, "Tasks", "1/2"), { width: 16 }))).toBe("Tasks ──── 1/2 ─");
  expect(textOf(await drawn((view) => Section(view, "A heading too long for it", "1/2"), { width: 16 }))).toBe("A headi… ─ 1/2 ─");
});

test("a pressable row fills with the focus color while it is the current one or under the pointer", async ($, on) => {
  const drawn = gallery($, on);
  const row = (isCurrent: boolean) => (view: View) =>
    pressRow(view, { key: "r", label: "Row", body: [{ text: "42 Port tabs" }], isCurrent, onPress: () => undefined });
  const partsOf = async (isCurrent: boolean) => {
    const line = await drawn(row(isCurrent));
    const [button] = childrenOf(line) as Node[];
    const [cells] = childrenOf(button as Node) as Node[];
    return { margin: line.props?.["marginLeft"], focused: button?.props?.["autoFocus"], fill: cells?.props?.["backgroundColor"], hover: cells?.hover, text: textOf(cells) };
  };

  expect(await partsOf(false)).toEqual({ margin: -1, focused: undefined, fill: undefined, hover: { backgroundColor: "selectionBg" }, text: "42 Port tabs" });
  expect(await partsOf(true)).toEqual({ margin: -1, focused: true, fill: "selectionBg", hover: { backgroundColor: "selectionBg" }, text: "42 Port tabs" });
});

test("on mobile a pressable row is a Button of its label between its lead and aside", async ($, on) => {
  const drawn = gallery($, on);
  const line = await drawn(
    (view) => pressRow(view, { key: "r", label: "Port tabs", lead: [{ text: "42" }], body: [{ text: "unused" }], aside: [{ text: "3m" }], onPress: () => undefined }),
    { surface: "mobile" },
  );

  expect(textOf(line)).toBe("42 Port tabs  3m");
});
