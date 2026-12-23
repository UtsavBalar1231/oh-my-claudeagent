import type { ElementConstructor, ElementTable, On, RenderElement, RenderSurface } from "claude-code";
import { type Engine, expect } from "claude-code/testing";
import { framesOf, rasterCells, svgOf } from "../../src/core/mascots.ts";
import { LOOP_MS, spriteBox, spritePng, spritePoses } from "../../src/core/sprites.ts";
import { type GlyphTier, glyphs } from "../../src/core/ui-kit.ts";
import { chip, type Paint, type Piece } from "../../src/core/visual.ts";
import { CodeBlock, Field, type Kit, kitOf, Line, type MascotBox, Pieces, ROW_GAP, rowsAtLeast, Run } from "../../hooks/ui.ts";
import { codeUnits, commitLayout, committedLayout, newLayout, scrollAt, ScrollRegion, scrollKeyed, type Unit } from "../../hooks/regions.ts";
import { test } from "./kit.ts";
import { childrenOf, isNode, PLUGIN } from "./world.ts";

type ColorOf<C, Prop extends string> = C extends (props: infer P) => unknown ? (P extends { [K in Prop]?: infer V } ? V : never) : never;
type HoverOf<C> = C extends (props: infer P) => unknown ? (P extends { hover?: infer H } ? NonNullable<H> : never) : never;
type TakesRaw<V> = "red" extends V ? true : string extends V ? true : false;

// Fails to compile when a color prop of the kit or a component takes a raw color string.
export const RAW_ACCEPTED = [
  false satisfies TakesRaw<ColorOf<Kit["Text"], "color">>,
  false satisfies TakesRaw<ColorOf<Kit["Text"], "backgroundColor">>,
  false satisfies TakesRaw<ColorOf<Kit["Box"], "borderColor">>,
  false satisfies TakesRaw<ColorOf<Kit["Box"], "backgroundColor">>,
  false satisfies TakesRaw<NonNullable<HoverOf<Kit["Box"]>["backgroundColor"]>>,
  false satisfies TakesRaw<NonNullable<HoverOf<Kit["Text"]>["color"]>>,
  false satisfies TakesRaw<NonNullable<HoverOf<Kit["Button"]>["color"]>>,
  false satisfies TakesRaw<Paint>,
];

type Draw = (kit: Kit) => RenderElement;

// A test registers its hooks before its first engine call, so one gallery serves every drawing.
function gallery($: Engine, on: On) {
  let draw: Draw = (kit) => kit.Text({ children: [""] });
  let tier: GlyphTier = "nerd";
  let isStill = false;
  let isBare = false;
  on("ui.render", { component: "Pane", requestId: "gallery" }, (engine, e) => draw(kitOf(engine.ui.resolve(e), e.surface, { tier, isStill, isBare })));
  return async (next: Draw, surface: RenderSurface = "terminal", glyphTier: GlyphTier = "nerd", still = false, bare = false) => {
    draw = next;
    tier = glyphTier;
    isStill = still;
    isBare = bare;
    const ui = await $.ui.mount({
      plugin: PLUGIN,
      surface,
      component: "Pane",
      requestId: "gallery",
      viewport: { columns: 120, rows: 40 },
      props: { title: "Gallery", isFocused: true, bodyColumns: 56, placement: "dock", scroll: { offset: 0, bodyRows: 36 }, view: {} },
    });
    const tree = await ui.drawn();
    await ui.unmount();
    return tree;
  };
}

// A drawn element carries `hover` beside its props and leaves out empty props.
const element = (type: string) => (props: Record<string, unknown>, ...children: unknown[]) => {
  const { hover, ...rest } = props;
  return { type, ...(Object.keys(rest).length === 0 ? {} : { props: rest }), ...(hover === undefined ? {} : { hover }), children };
};
const stamp = <T extends object>(tree: T) => ({ ...tree, part: { plugin: "test" } });
const text = element("Text");
const box = element("Box");

const HEAD: readonly Piece[] = [{ text: "--", color: "subtle" }, { text: " " }, { text: "Tasks", color: "text", bold: true }, { text: " 1/2 " }];

test("a line is one row of spans cut at its end", async ($, on) => {
  const drawn = gallery($, on);
  expect(await drawn((kit) => Line(kit, HEAD))).toEqual(
    stamp(text(
      { wrap: "truncate-end" },
      text({ color: "subtle" }, "--"),
      text({}, " "),
      text({ color: "text", weight: "semibold" }, "Tasks"),
      text({}, " 1/2 "),
    )),
  );
});

test("on a remote surface a line is a clipped row around one box that does not shrink, so no span wraps or turns to an ellipsis", async ($, on) => {
  const drawn = gallery($, on);
  expect(await drawn((kit) => Line(kit, HEAD), "desktop")).toEqual(
    stamp(box(
      { flexDirection: "row", overflow: "hidden" },
      box(
        { flexShrink: 0 },
        text(
          { mono: true },
          text({ color: "subtle", mono: true }, "--"),
          text({ mono: true }, " "),
          text({ color: "text", weight: "semibold", bold: true, mono: true }, "Tasks"),
          text({ mono: true }, " 1/2 "),
        ),
      ),
    )),
  );
});

test("on a remote surface a region draws every unit in one column, with no cue, no height and nothing for the keys to move", async ($, on) => {
  const drawn = gallery($, on);
  const units = (kit: Kit): Unit[] => Array.from({ length: 10 }, (_, n) => ({ element: kit.Text({ children: [`line ${n + 1}`] }), rows: 1 }));
  const tree = await drawn((kit) => {
    const layout = newLayout(0, 0);
    const region = ScrollRegion({ kit, g: glyphs("unicode"), key: "r", left: 0, top: 0, width: 30, height: 3, units: units(kit), layout });
    commitLayout("p", layout);
    return region;
  }, "desktop");
  expect(tree).toEqual(stamp(box({ key: "r", width: 30, flexDirection: "column" }, ...Array.from({ length: 10 }, (_, n) => text({ tabular: true }, `line ${n + 1}`)))));
  expect(scrollKeyed("p", 1, "row")).toBe(false);
});

test("code is one block a remote surface wraps itself, and a row per block on the terminal", async ($, on) => {
  const drawn = gallery($, on);
  const source = "first line of output\nsecond";
  const sources = async (surface: RenderSurface) => {
    const tree = await drawn((kit) => kit.Box({ children: codeUnits(kit, `${source}\n\n`, 10, "bash").map((unit) => unit.element) }), surface);
    return isNode(tree) ? childrenOf(tree).flatMap((block) => (isNode(block) && block.type === "Code" ? [block.props?.["source"]] : [])) : [];
  };
  expect(await sources("desktop")).toEqual([source]);
  expect(await sources("terminal")).toEqual(["first", "line of", "output", "second"]);
});

test("a tree's fewest rows: one per text or markdown, code by line, a border two, a row its tallest, nothing out of the flow", async ($, on) => {
  const drawn = gallery($, on);
  const tree = await drawn((kit) =>
    kit.Box({
      flexDirection: "column",
      children: [
        kit.Box({ borderStyle: "round", flexDirection: "column", children: [kit.Markdown({ text: "a long paragraph" }), kit.Markdown({ text: " " })] }),
        kit.Box({ flexDirection: "row", children: [kit.Text({ children: ["a"] }), kit.Box({ flexDirection: "column", children: [kit.Text({ children: ["b"] }), kit.Text({ children: ["c"] })] })] }),
        CodeBlock(kit, { source: "one\ntwo" }),
        kit.Box({ position: "absolute", top: 0, children: [kit.Text({ children: ["over"] })] }),
        kit.Text({ children: [""] }),
      ],
    }),
  );
  expect(rowsAtLeast(tree)).toBe(3 + 2 + 2);
});

test("a row's plain text turns text on hover, holds bold when focused and dims when done; a chip and a state mark keep their colors", async ($, on) => {
  const drawn = gallery($, on);
  const pieces = [{ text: "✓ ", color: "success" as const }, { text: "42 Port tabs " }, chip("PROVEN", "ok", false)];
  const proven = text({ color: "inverseText", backgroundColor: "success", weight: "semibold" }, " PROVEN ");
  const row = (...children: unknown[]) => stamp(box({ key: "r" }, text({ wrap: "truncate-end" }, ...children)));
  const drawRow = (spec?: Parameters<typeof Pieces>[2]) => drawn((kit) => kit.Box({ key: "r", children: [Pieces(kit, pieces, spec)] }));

  expect(await drawRow()).toEqual(row(text({ color: "success" }, "✓ "), text({ hover: { color: "text" } }, "42 Port tabs "), proven));
  expect(await drawRow({ isFocused: true })).toEqual(row(text({ color: "success", weight: "semibold" }, "✓ "), text({ color: "text", weight: "semibold" }, "42 Port tabs "), proven));
  expect(await drawRow({ isDone: true })).toEqual(row(text({ color: "inactive", hover: { color: "text" } }, "✓ "), text({ color: "inactive", hover: { color: "text" } }, "42 Port tabs "), proven));
  expect(await drawRow({ isFocused: true, isDone: true })).toEqual(row(text({ color: "text", weight: "semibold" }, "✓ "), text({ color: "text", weight: "semibold" }, "42 Port tabs "), proven));
});

test("code is highlighted by language, and drawn as a diff only when its hunk counts hold", async ($, on) => {
  const drawn = gallery($, on);
  const diff = "@@ -1,2 +1,2 @@\n a\n-b\n+c";
  const broken = "@@ -1,4 +1,5 @@\n a\n-b\n+c";
  expect(await drawn((kit) => CodeBlock(kit, { source: "just ci", language: "bash" }))).toEqual({
    type: "Code",
    props: { source: "just ci", language: "bash" },
  });
  expect(await drawn((kit) => CodeBlock(kit, { source: diff, isDiff: true }))).toEqual({
    type: "Code",
    props: { source: diff, format: "diff" },
  });
  expect(await drawn((kit) => CodeBlock(kit, { source: broken, language: "diff", isDiff: true }))).toEqual({
    type: "Code",
    props: { source: broken, language: "diff" },
  });
});

test("a field is an Input where the surface has one and its value as text on mobile", async ($, on) => {
  const drawn = gallery($, on);
  const spec = { key: "find", label: "/ ", placeholder: "filter tasks", value: "", onSubmit: () => undefined };
  expect(await drawn((kit) => Field(kit, spec))).toEqual({
    type: "Input",
    props: { key: "find", label: "/ ", placeholder: "filter tasks", value: "" },
    press: expect.anything(),
  });
  expect(await drawn((kit) => Field(kit, spec), "mobile")).toEqual(
    stamp(text({ wrap: "truncate-end" }, "/ ", text({ dimColor: true }, "filter tasks"))),
  );
  expect(await drawn((kit) => Field(kit, { ...spec, value: "43" }), "mobile")).toEqual(stamp(text({ wrap: "truncate-end", tabular: true }, "/ ", "43")));
});

const MASCOT_STATES = ["working", "done", "failed", "idle"] as const;
const BOX = spriteBox(3, { width: 10, height: 20 });
const mascotOrNothing = (type: string, state: (typeof MASCOT_STATES)[number], frame: number, place: MascotBox = BOX) => (kit: Kit) =>
  kit.mascot(type, state, "m", frame, place) ?? kit.Text({ children: ["none"] });

test("a terminal mascot is a picture that fills its box, its frame moving only while it works", async ($, on) => {
  const drawn = gallery($, on);
  const picture = (png: string) => ({ type: "Image", props: { key: "m", source: { png }, columns: BOX.columns, rows: BOX.rows, alt: " " } });
  for (const state of MASCOT_STATES) {
    const at = state === "working" ? 5 : 0;
    expect(await drawn(mascotOrNothing("oh-my-claudeagent:executor", state, 5))).toMatchObject(picture(spritePng("executor", state, at, BOX)));
  }
  expect(spritePng("executor", "working", 5, BOX)).not.toBe(spritePng("executor", "working", 0, BOX));
});

test("a terminal that draws no picture gets the 15 by 4 mini, at half the picture's frame rate", async ($, on) => {
  const drawn = gallery($, on);
  const raster = (cells: string) => ({ type: "Raster", props: { key: "m", columns: 15, rows: 4, cells } });
  for (const state of MASCOT_STATES) {
    const frames = framesOf("executor", state, "mini");
    const moves = state === "working";
    const at = (frame: number) => raster(rasterCells(frames[moves ? Math.floor(frame / 2) % frames.length : 0]!));
    for (const frame of [0, 1, 3, 2 * frames.length + 2]) expect(await drawn(mascotOrNothing("executor", state, frame, "blocks"))).toMatchObject(at(frame));
  }
});

test("a remote mascot is an Svg with its alt, sized by its box, interactive only while working outside the desktop, and the same props for every frame", async ($, on) => {
  const drawn = gallery($, on);
  for (const surface of ["desktop", "mobile", "vscode"] as const) {
    for (const state of MASCOT_STATES) {
      const moves = state === "working" && surface !== "desktop";
      const poses = spritePoses("planner", state);
      const props = { source: svgOf(poses, LOOP_MS, !moves), alt: `planner ${state}`, width: 72, height: 72, ...(moves ? { isInteractive: true } : {}) };
      const first = await drawn(mascotOrNothing("planner", state, 0), surface);
      expect(first).toMatchObject({ type: "Svg", props });
      expect(Object.keys((first as { props: object }).props)).toEqual(Object.keys(props));
      const later = await drawn(mascotOrNothing("planner", state, 7), surface);
      expect(JSON.stringify(later)).toBe(JSON.stringify(first));
    }
  }
  const tall = await drawn(mascotOrNothing("planner", "done", 0, spriteBox(6, undefined)), "desktop");
  expect(tall).toMatchObject({ props: { width: 144, height: 144 } });
});

test("a still kit draws a working mascot as frame 0 on the terminal and as a one-frame Svg without isInteractive elsewhere", async ($, on) => {
  const drawn = gallery($, on);
  expect(await drawn(mascotOrNothing("executor", "working", 3), "terminal", "nerd", true)).toMatchObject({ type: "Image", props: { source: { png: spritePng("executor", "working", 0, BOX) } } });
  const svg = (await drawn(mascotOrNothing("executor", "working", 3), "mobile", "nerd", true)) as { props: Record<string, unknown> };
  expect(svg.props["source"]).toBe(svgOf(spritePoses("executor", "working"), LOOP_MS, true));
  expect("isInteractive" in svg.props).toBe(false);
});

test("a mascot draws nothing for an unknown agent, the ASCII tier or a screen reader", async ($, on) => {
  const drawn = gallery($, on);
  const mascot = (type: string) => mascotOrNothing(type, "working", 0);
  const none = stamp(text({}, "none"));
  expect(await drawn(mascot("nobody"))).toEqual(none);
  expect(await drawn(mascot("executor"), "terminal", "ascii")).toEqual(none);
  expect(await drawn(mascot("executor"), "desktop", "ascii")).toEqual(none);
  expect(await drawn(mascot("executor"), "terminal", "nerd", false, true)).toEqual(none);
  expect(await drawn(mascot("executor"), "desktop", "nerd", false, true)).toEqual(none);
});

test("a Raster counts as its own rows", async ($, on) => {
  const drawn = gallery($, on);
  const tree = await drawn((kit) => kit.Box({ flexDirection: "row", children: [kit.mascot("executor", "idle", "m", 0, "blocks") ?? kit.Text({ children: [""] }), kit.Text({ children: ["name"] })] }));
  expect(rowsAtLeast(tree)).toBe(4);
});

// Every `height` a drawing sets, and its text in drawing order.
function heightsOf(node: unknown): number[] {
  if (!isNode(node)) return [];
  const height = node.props?.["height"];
  return [...(typeof height === "number" ? [height] : []), ...childrenOf(node).flatMap(heightsOf)];
}
function textIn(node: unknown): string[] {
  if (typeof node === "string") return [node];
  return isNode(node) ? childrenOf(node).flatMap(textIn) : [];
}

test("a region too short for its cues draws no cue and no height below one row, and still scrolls by key", async ($, on) => {
  const drawn = gallery($, on);
  const units = (kit: Kit): Unit[] => Array.from({ length: 10 }, (_, n) => ({ element: kit.Text({ children: [`line ${n + 1}`] }), rows: 1 }));
  const region = (height: number) => (kit: Kit) => {
    const layout = newLayout(0, 0);
    const element = ScrollRegion({ kit, g: glyphs("unicode"), key: "r", left: 0, top: 0, width: 30, height, units: units(kit), layout });
    commitLayout("p", layout);
    return element;
  };
  for (const height of [0, 1, 2]) {
    const tree = await drawn(region(height));
    expect(heightsOf(tree).every((value) => value >= 1)).toBe(true);
    expect(textIn(tree).some((text) => text.includes("more"))).toBe(false);
  }
  expect(scrollKeyed("p", 1, "row")).toBe(true);
  expect(textIn(await drawn(region(2)))).toEqual(["line 2", "line 3"]);
  const cued = await drawn(region(3));
  expect(textIn(cued).map((text) => text.trim())).toEqual(["↑ 1 more", "line 2", "↓ more · wheel to scroll"]);
  expect(scrollKeyed("p", 1, "end")).toBe(true);
  expect(textIn(await drawn(region(3))).map((text) => text.trim())).toEqual(["↑ 8 more", "line 9", "line 10"]);
});

test("of two overlapping drawings the one that started later is the layout scrolling reads, whichever finishes last", async ($, on) => {
  const drawn = gallery($, on);
  const units = (kit: Kit): Unit[] => Array.from({ length: 10 }, (_, n) => ({ element: kit.Text({ children: [`line ${n + 1}`] }), rows: 1 }));
  const older = newLayout(1, 0);
  const newer = newLayout(1, 0);
  await drawn((kit) => ScrollRegion({ kit, g: glyphs("unicode"), key: "old", left: 0, top: 0, width: 30, height: 3, units: units(kit), layout: older }));
  await drawn((kit) => ScrollRegion({ kit, g: glyphs("unicode"), key: "new", left: 40, top: 0, width: 30, height: 3, units: units(kit), layout: newer }));
  commitLayout("p", newer);
  commitLayout("p", older);
  expect(committedLayout("p")).toBe(newer);
  expect(committedLayout("p").regions.map((region) => region.key)).toEqual(["new"]);
  expect(await scrollAt(committedLayout("p"), { column: 5, row: 1 }, 1)).toBe(false);
  expect(await scrollAt(committedLayout("p"), { column: 45, row: 1 }, 1)).toBe(true);
});

test("a pointer's column is taken from the tab's own, past the columns drawn before it", async ($, on) => {
  const drawn = gallery($, on);
  const units = (kit: Kit): Unit[] => Array.from({ length: 10 }, (_, n) => ({ element: kit.Text({ children: [`line ${n + 1}`] }), rows: 1 }));
  const layout = newLayout(1, 0, 1);
  await drawn((kit) => ScrollRegion({ kit, g: glyphs("unicode"), key: "r", left: 0, top: 0, width: 30, height: 3, units: units(kit), layout }));
  expect(await scrollAt(layout, { column: 0, row: 1 }, 1)).toBe(false);
  expect(await scrollAt(layout, { column: 1, row: 1 }, 1)).toBe(true);
  expect(await scrollAt(layout, { column: 30, row: 1 }, 1)).toBe(true);
  expect(await scrollAt(layout, { column: 31, row: 1 }, 1)).toBe(false);
});

test("each pane scrolls by its own committed layout, whichever drew last", async ($, on) => {
  const drawn = gallery($, on);
  const units = (kit: Kit): Unit[] => Array.from({ length: 10 }, (_, n) => ({ element: kit.Text({ children: [`line ${n + 1}`] }), rows: 1 }));
  const first = newLayout(0, 0);
  const second = newLayout(0, 0);
  await drawn((kit) => ScrollRegion({ kit, g: glyphs("unicode"), key: "first", left: 0, top: 0, width: 30, height: 3, units: units(kit), layout: first }));
  await drawn((kit) => ScrollRegion({ kit, g: glyphs("unicode"), key: "second", left: 0, top: 0, width: 30, height: 3, units: units(kit), layout: second }));
  commitLayout("a", first);
  commitLayout("b", second);
  expect(committedLayout("a")).toBe(first);
  expect(committedLayout("b")).toBe(second);
  expect(committedLayout("never drawn").regions).toEqual([]);
  expect(scrollKeyed("never drawn", 1, "row")).toBe(false);
});

const placeholder: RenderElement = { type: "Box", children: [] };

// A table of plain functions that store the props each element is built with.
function recording() {
  const calls: { type: string; props: object }[] = [];
  const draw = <P extends object>(type: string): ElementConstructor<P> => (props) => (calls.push({ type, props }), placeholder);
  const table: ElementTable<"mobile"> = {
    Box: draw("Box"),
    Text: draw("Text"),
    Button: draw("Button"),
    Input: draw("Input"),
    Select: draw("Select"),
    Svg: draw("Svg"),
    Link: draw("Link"),
    Code: draw("Code"),
    Markdown: draw("Markdown"),
    Progress: draw("Progress"),
    Shader: draw("Shader"),
    Image: draw("Image"),
  };
  return { calls, table };
}

const BOLD_TITLE = { bold: true, color: "text", hover: { bold: true }, children: ["Tasks"] } as const;

test("on a remote surface Text sends semibold for bold, Run sets mono on its container and every span, and other digits are tabular", () => {
  const { calls, table } = recording();
  const kit = kitOf(table, "desktop");
  kit.Text(BOLD_TITLE);
  kit.Text({ children: ["3 tasks"] });
  kit.Text({ children: ["no digits"] });
  kit.Text({ weight: "regular", children: [placeholder, "1"] });
  Run(kit, [
    { style: { bold: true }, text: "Tasks" },
    { style: {}, text: "1/2" },
  ]);
  expect(ROW_GAP).toBe("md");
  expect(calls.map(({ type, props }) => ({ type, ...props }))).toEqual([
    { type: "Text", color: "text", weight: "semibold", hover: { bold: true }, children: ["Tasks"] },
    { type: "Text", tabular: true, children: ["3 tasks"] },
    { type: "Text", children: ["no digits"] },
    { type: "Text", weight: "regular", tabular: true, children: [placeholder, "1"] },
    { type: "Text", weight: "semibold", mono: true, children: ["Tasks"] },
    { type: "Text", mono: true, children: ["1/2"] },
    { type: "Text", mono: true, children: [placeholder, placeholder] },
    { type: "Box", flexShrink: 0, children: [placeholder] },
    { type: "Box", flexDirection: "row", overflow: "hidden", children: [placeholder] },
  ]);
});

test("on the terminal the kit sends semibold for bold and nothing else: no mono and no tabular", () => {
  const { calls, table } = recording();
  const kit = kitOf(table, "terminal");
  kit.Text({ bold: true, children: ["3 tasks"] });
  Run(kit, [{ style: { bold: true }, text: "1/2" }]);
  expect(calls.map(({ type, props }) => ({ type, ...props }))).toEqual([
    { type: "Text", weight: "semibold", children: ["3 tasks"] },
    { type: "Text", weight: "semibold", children: ["1/2"] },
    { type: "Text", wrap: "truncate-end", children: [placeholder] },
  ]);
});
