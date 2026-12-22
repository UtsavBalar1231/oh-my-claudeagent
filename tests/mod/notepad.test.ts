import { type Engine, expect, type Mounted } from "claude-code/testing";
import { formatWhen, sinceText, usableColumns } from "../../src/core/ui-kit.ts";
import { test } from "./kit.ts";
import {
  bodyColumns,
  cellsAcross,
  childrenOf,
  focusRequests,
  isAscii,
  isNode,
  type Node,
  nodeByKey,
  pane,
  ROOT,
  run,
  type Size,
  SIZES,
  spreadRows,
  textOf,
  topRows,
  touchDir,
  world,
  write,
} from "./world.ts";

const PADS = `${ROOT}/.omca/notepads`;
const LEARNED_AT = Date.UTC(2026, 9, 2, 9, 15, 0);
const LISTED_AT = Date.UTC(2026, 9, 2, 11, 0, 0);
const ISSUE_AT = Date.UTC(2026, 9, 2, 10, 0, 0);
// The time the world's clock starts at.
const NOW = Date.UTC(2026, 9, 2, 12, 0, 0);
// A world's first file is its oldest, so `sample` is the most recently written notepad.
const FILES = {
  [`${PADS}/other/learnings.md`]: "\n## 2026-10-01T10:00:00Z\n\nThe other plan's ledger note.\n",
  [`${PADS}/sample/learnings.md`]: "\n## 2026-10-02T09:15:00Z\n\nThe ledger rotates at 1,000 entries.\n\n## 2026-10-02T11:00:00Z\n\n- one\n- two\n",
  [`${PADS}/sample/issues.md`]: "\n## 2026-10-02T10:00:00Z\n\nexport `API_TOKEN=abc123def` first\n",
};
const SCROLL = { component: "Pane", requestId: "omca", offset: 0, origin: { kind: "person" } } as const;
const DOCK_200: Size = { columns: 200, rows: 50, placement: "dock" };
const PAGE_120: Size = { columns: 120, rows: 60, placement: "dock" };
const SECTIONS = ["learnings", "issues", "decisions", "problems"] as const;

// The tab row and, in a pane of 20 body rows or more, the rule and the blank row under it.
const chrome = (size: Size) => (size.placement === "dock" && size.rows - 4 >= 20 ? 3 : 1);

type Tree = Pick<Mounted<"terminal" | "desktop", "Pane">, "drawn">;
// The rows under the tab bar, column Boxes spread into the rows they hold.
const body = async (ui: Tree, size: Size) => spreadRows(await ui.drawn()).slice(chrome(size)).map((row) => row.trimEnd());
const header = async (ui: Tree, size: Size) => (await body(ui, size))[0];
// A section row: its mark, name and count at the left, the age of its newest note at the right edge.
const sectionRow = (left: string, at: number, width: number) => {
  const age = sinceText(NOW - at);
  return `${left.padEnd(width - age.length)}${age}`;
};
const widthOf = (size: Size) => usableColumns(bodyColumns(size)) - 1;
const heading = (name: string, count: string, width: number) => `${name} ${"─".repeat(width - name.length - count.length - 4)} ${count} ─`;

type Piece = { text: string; color?: unknown };
// The pieces of a pressable row on the terminal: a Button over a Box around one Text.
const piecesOf = (tree: unknown, key: string): Piece[] => {
  const line = childrenOf(nodeByKey(tree, `cells-${key}`) ?? { type: "Box" }).filter(isNode)[0];
  return childrenOf(line ?? { type: "Text" }).filter(isNode).map((piece) => ({ text: childrenOf(piece).join(""), ...(piece.props?.["color"] === undefined ? {} : { color: piece.props["color"] }) }));
};
const filled = (tree: unknown) => SECTIONS.filter((name) => nodeByKey(tree, `cells-notepad-section-${name}`)?.props?.["backgroundColor"] === "selectionBg");
const ring = ($: Engine, element: string) => $.ui.focus({ component: "Pane", requestId: "omca", element, origin: { kind: "person" } });
const cuesOf = (region: Node | undefined): string => JSON.stringify(childrenOf(region ?? { type: "Box" }).filter((child) => isNode(child) && child.type === "Text"));

const entries = (count: number, word: string) =>
  Array.from({ length: count }, (_, index) => `\n## 2026-10-02T09:${String(index).padStart(2, "0")}:00Z\n\n${word} ${index}.\n`).join("");

async function open($: Engine, size: Size) {
  await $.command.run(run(""));
  const ui = await $.ui.mount(pane("terminal", size));
  await ui.press({ key: "4" });
  return ui;
}

const hotkeys = async (ui: Pick<Mounted<"terminal" | "desktop", "Pane">, "findAll">) =>
  (await ui.findAll({ type: "Button" })).flatMap((found) => (typeof found.props["hotkey"] === "string" && !/^\d$/.test(found.props["hotkey"]) ? [found.props["hotkey"]] : [])).sort();

test("the Notes tab opens on one row per section with its count and the age of its newest note, and a muted line for a section with none", async ($, on) => {
  world(on, FILES);
  const ui = await open($, PAGE_120);
  const width = widthOf(PAGE_120);

  expect((await body(ui, PAGE_120)).slice(0, 6)).toEqual([
    "sample · 3 notes · 1 masked",
    "",
    sectionRow("● Learnings  2 notes", LISTED_AT, width),
    sectionRow("● Issues     1 note", ISSUE_AT, width),
    "○ Decisions  nothing yet",
    "○ Problems   nothing yet",
  ]);
  expect((await body(ui, PAGE_120)).at(-1)).toBe("f: Find  l: Plans (2)");
  const tree = await ui.drawn();
  expect(piecesOf(tree, "notepad-section-learnings")[0]).toEqual({ text: "● ", color: "permission" });
  expect(piecesOf(tree, "notepad-section-issues")[0]).toEqual({ text: "● ", color: "warning" });
  // The row in focus draws its muted text in the text color; the others keep it muted.
  expect(piecesOf(tree, "notepad-section-learnings").at(-1)).toEqual({ text: "1h ago", color: "text" });
  expect(piecesOf(tree, "notepad-section-issues").at(-1)).toEqual({ text: "2h ago", color: "inactive" });
  expect((await ui.find({ key: "notepad-section-learnings" }))?.props).toMatchObject({ label: "Learnings: 2 notes", autoFocus: true });
  expect(await ui.find({ key: "notepad-section-decisions" })).toBeUndefined();
  await ui.unmount();
});

test("the first section with a note takes the ring and is previewed when the ones before it are empty", async ($, on) => {
  world(on, { [`${PADS}/sample/problems.md`]: "\n## 2026-10-02T12:00:00Z\n\nA problem.\n" });
  const ui = await open($, DOCK_200);
  const width = widthOf(DOCK_200);
  expect((await body(ui, DOCK_200)).slice(2, 10)).toEqual([
    "○ Learnings  nothing yet",
    "○ Issues     nothing yet",
    "○ Decisions  nothing yet",
    sectionRow("● Problems   1 note", NOW, width),
    "",
    heading("Problems", "1 note", width),
    formatWhen(NOW),
    "A problem.",
  ]);
  expect(filled(await ui.drawn())).toEqual(["problems"]);
  expect((await ui.findAll({ type: "Button" })).filter((found) => found.props["autoFocus"] === true).map((found) => found.key)).toEqual(["notepad-section-problems"]);
  await ui.unmount();
});

test("the preview shows the section whose row holds the focus, its secrets masked, and stays while the ring is on a key", async ($, on) => {
  world(on, FILES);
  const ui = await open($, PAGE_120);
  const width = widthOf(PAGE_120);
  const preview = async () => (await body(ui, PAGE_120)).slice(7, -1).filter((row) => row !== "");
  const learnings = [heading("Learnings", "2 notes", width), formatWhen(LEARNED_AT), "The ledger rotates at 1,000 entries.", formatWhen(LISTED_AT), "- one", "- two"];
  expect(await preview()).toEqual(learnings);

  await ring($, "notepad-section-issues");
  const issues = [heading("Issues", "1 note", width), formatWhen(ISSUE_AT), "export API_TOKEN=‹masked› first"];
  expect(await preview()).toEqual(issues);
  expect(filled(await ui.drawn())).toEqual(["issues"]);

  await ring($, "f");
  expect(await preview()).toEqual(issues);
  await ring($, "notepad-section-learnings");
  expect(await preview()).toEqual(learnings);
  await ui.unmount();
});

test("a wheel tick over a long preview scrolls it, and another section's row puts it back at its top", async ($, on) => {
  world(on, { ...FILES, [`${PADS}/sample/learnings.md`]: entries(40, "Ledger") });
  const ui = await open($, PAGE_120);
  const region = async () => nodeByKey(await ui.drawn(), "notepad-preview");
  const moved = async () => Number(/↑ (\d+) more/.exec(cuesOf(await region()))?.[1] ?? 0);
  // Under the tab bar's three rows: the header, a blank row, four section rows, a blank row and the preview's heading.
  const tick = (by: number) => $.ui.scroll({ ...SCROLL, by, bodyRows: 56, contentRows: 57, pointer: { column: 2, row: chrome(PAGE_120) + 9 } });

  expect(cuesOf(await region())).toContain("wheel to scroll");
  await tick(3);
  expect(await moved()).toBe(3);
  await ring($, "notepad-section-issues");
  await ring($, "notepad-section-learnings");
  expect(await moved()).toBe(0);
  await ui.unmount();
});

test("a pane with no room under the rows draws no preview", async ($, on) => {
  world(on, FILES);
  const size: Size = { columns: 80, rows: 24, placement: "inline" };
  const ui = await open($, size);
  const width = widthOf(size);
  expect(await body(ui, size)).toEqual([
    "sample · 3 notes · 1 masked",
    sectionRow("● Learnings  2 notes", LISTED_AT, width),
    sectionRow("● Issues     1 note", ISSUE_AT, width),
    "○ Decisions  nothing yet",
    "○ Problems   nothing yet",
    "f: Find  l: Plans (2)",
  ]);
  await ui.unmount();
});

test("Enter on a row opens its page with every note under the time it was written, the keys last, and b returns with the ring on that row", async ($, on) => {
  const w = world(on, FILES);
  const ui = await open($, PAGE_120);

  await ui.press({ key: "notepad-section-learnings" });
  const page = await body(ui, PAGE_120);
  expect(page.slice(0, 8)).toEqual([
    "sample · Learnings · 2 notes",
    "",
    formatWhen(LEARNED_AT),
    "The ledger rotates at 1,000 entries.",
    "",
    formatWhen(LISTED_AT),
    "- one",
    "- two",
  ]);
  expect(page.slice(8, -1).filter((row) => row !== "")).toEqual([]);
  expect(page.at(-1)).toBe("b: Back  f: Find");
  expect(page).toHaveLength(PAGE_120.rows - 4 - chrome(PAGE_120));

  await ui.press({ key: "b" });
  await w.clock.settle();
  expect(focusRequests(w.logs).at(-1)).toBe("notepad-section-learnings");
  expect(await ui.find({ key: "notepad-page" })).toBeUndefined();
  expect((await ui.find({ key: "notepad-section-learnings" }))?.props).toMatchObject({ label: "Learnings: 2 notes" });

  await ui.press({ key: "notepad-section-issues" });
  expect(await header(ui, PAGE_120)).toBe("sample · Issues · 1 note · 1 masked");
  expect(await ui.find({ type: "Text", text: "API_TOKEN=‹masked›" })).toBeDefined();
  await ui.unmount();
});

test("no secret reaches the index, a page or a remote surface, and Find cannot match it", async ($, on) => {
  const w = world(on, FILES);
  await $.command.run(run(""));
  for (const surface of ["terminal", "desktop", "vscode"] as const) {
    w.surfaces = [surface];
    const ui = await $.ui.mount(pane(surface, PAGE_120));
    await ui.press({ key: "4" });
    expect(JSON.stringify(await ui.drawn()), surface).not.toContain("abc123def");
    await ui.press({ key: "notepad-section-issues" });
    const page = JSON.stringify(await ui.drawn());
    expect(page, surface).toContain("‹masked›");
    expect(page, surface).not.toContain("abc123def");
    await ui.press({ key: "b" });
    await ui.unmount();
  }

  w.surfaces = ["terminal"];
  const ui = await open($, PAGE_120);
  await ui.press({ key: "f" });
  await ui.input({ key: "notepad-find", text: "abc123def", kind: "change" });
  expect((await body(ui, PAGE_120)).slice(3, 5)).toEqual(["○ Learnings  no match", "○ Issues     no match"]);
  await ui.unmount();
});

test("Find filters the index and the page, a page query with no match is named, and Clear restores both", async ($, on) => {
  const w = world(on, FILES);
  const ui = await open($, DOCK_200);
  const width = widthOf(DOCK_200);

  await ui.press({ key: "f" });
  await w.clock.settle();
  expect((await ui.find({ key: "notepad-find" }))?.props).toEqual({ key: "notepad-find", label: "Find", placeholder: "find in the notes", value: "" });
  await ui.input({ key: "notepad-find", text: "LEDGER", kind: "change" });
  expect(await header(ui, DOCK_200)).toBe("sample · 1 of 3 notes match · 1 masked");
  expect((await body(ui, DOCK_200)).slice(3, 7)).toEqual([
    sectionRow("● Learnings  1 of 2 match", LEARNED_AT, width),
    "○ Issues     no match",
    "○ Decisions  nothing yet",
    "○ Problems   nothing yet",
  ]);
  expect(await ui.find({ key: "notepad-section-issues" })).toBeUndefined();

  await ui.press({ key: "notepad-section-learnings" });
  expect(await header(ui, DOCK_200)).toBe("sample · Learnings · 1 of 2 notes match");
  expect(await hotkeys(ui)).toEqual(["b", "f", "w"]);
  expect(await ui.find({ type: "Text", text: "The ledger rotates at 1,000 entries." })).toBeDefined();
  expect(await ui.find({ type: "Text", text: "one" })).toBeUndefined();

  await ui.input({ key: "notepad-find", text: "nowhere", kind: "change" });
  expect(await header(ui, DOCK_200)).toBe("sample · Learnings · 0 of 2 notes match");
  expect(await ui.find({ type: "Text", text: 'No note matches "nowhere"' })).toBeDefined();

  await ui.press({ key: "w" });
  expect(await header(ui, DOCK_200)).toBe("sample · Learnings · 2 notes");
  expect(await ui.find({ key: "notepad-find" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: "one" })).toBeDefined();
  await ui.press({ key: "b" });
  expect(await header(ui, DOCK_200)).toBe("sample · 3 notes · 1 masked");
  expect((await ui.find({ key: "notepad-section-issues" }))?.props).toMatchObject({ label: "Issues: 1 note" });
  await ui.unmount();
});

test("a refresh that empties the open section returns to the index", async ($, on) => {
  const w = world(on, FILES);
  const ui = await open($, DOCK_200);
  await ui.press({ key: "notepad-section-issues" });
  expect(await ui.find({ key: "notepad-page" })).toBeDefined();

  write(w, `${PADS}/sample/issues.md`, "");
  await w.clock.advance(2000);
  await ui.redraw();
  expect(await ui.find({ key: "notepad-page" })).toBeUndefined();
  expect((await body(ui, DOCK_200)).slice(0, 6)).toEqual([
    "sample · 2 notes",
    "",
    sectionRow("● Learnings  2 notes", LISTED_AT, widthOf(DOCK_200)),
    "○ Issues     nothing yet",
    "○ Decisions  nothing yet",
    "○ Problems   nothing yet",
  ]);
  await ui.unmount();
});

test("a wheel tick over the page scrolls it by units, the scroll keys move it, and its last row is reachable", async ($, on) => {
  world(on, { ...FILES, [`${PADS}/sample/learnings.md`]: entries(40, "Ledger") });
  const ui = await open($, PAGE_120);
  await ui.press({ key: "notepad-section-learnings" });
  // The page's region starts under the tab bar, the header and a blank row.
  const top = chrome(PAGE_120) + 2;
  const tick = (by: number) => $.ui.scroll({ ...SCROLL, by, bodyRows: 56, contentRows: 57, pointer: { column: 2, row: top } });
  const key = (by: number) => $.ui.scroll({ ...SCROLL, by, bodyRows: 56, contentRows: 57 });
  const region = async () => nodeByKey(await ui.drawn(), "notepad-page");
  const moved = async () => Number(/↑ (\d+) more/.exec(cuesOf(await region()))?.[1] ?? 0);

  expect((await region())?.props?.["height"]).toBe(PAGE_120.rows - 4 - chrome(PAGE_120) - 3);
  expect(cuesOf(await region())).toContain("wheel to scroll");
  expect(await moved()).toBe(0);
  await tick(3);
  expect(await moved()).toBe(3);
  await ring($, "f");
  await key(2);
  expect(await moved()).toBe(5);
  await tick(-5);
  expect(await moved()).toBe(0);

  await tick(1000);
  expect(cuesOf(await region())).not.toContain("wheel to scroll");
  expect(JSON.stringify(childrenOf((await region()) ?? { type: "Box" }).at(-1))).toContain("Ledger 39.");
  await ui.unmount();
});

test("on Desktop the index has no preview, the page holds every note with its keys under the header, and every wheel tick reaches the engine", async ($, on) => {
  const w = world(on, { ...FILES, [`${PADS}/sample/learnings.md`]: entries(40, "Ledger") });
  let reached = 0;
  on("ui.scroll", () => {
    reached += 1;
    return {};
  });
  await $.command.run(run(""));

  w.surfaces = ["desktop"];
  const desktop = await $.ui.mount(pane("desktop", PAGE_120));
  await desktop.press({ key: "4" });
  const row = nodeByKey(await desktop.drawn(), "notepad-section-learnings");
  expect(row?.props?.["label"]).toBe("Learnings: 40 notes");
  expect(childrenOf(row ?? { type: "Button" }).every((child) => isNode(child) && child.props?.["mono"] === true)).toBe(true);
  expect(textOf(row)).toEndWith(sinceText(NOW - Date.UTC(2026, 9, 2, 9, 39, 0)));
  expect(nodeByKey(await desktop.drawn(), "notepad-preview")).toBeUndefined();
  expect(topRows(await desktop.drawn()).map((child) => (child as Node).props?.["key"]).at(-1)).toBe("notepad-keys");

  await desktop.press({ key: "notepad-section-learnings" });
  await w.clock.settle();
  expect(focusRequests(w.logs).at(-1)).toBe("b");
  // The tab row, then the header, the blank row, the keys and the body.
  expect(topRows(await desktop.drawn()).slice(1).map((child) => (child as Node).props?.["key"])).toEqual([undefined, undefined, "notepad-keys", "notepad-page"]);
  const tree = JSON.stringify(await desktop.drawn());
  expect(Array.from({ length: 40 }, (_, n) => tree.includes(`"Ledger ${n}."`))).toEqual(Array(40).fill(true));
  expect(tree).not.toContain("wheel to scroll");
  await $.ui.scroll({ ...SCROLL, by: 3, bodyRows: 12, contentRows: 120 });
  expect(reached).toBe(1);

  await desktop.press({ key: "b" });
  await desktop.press({ key: "l" });
  await desktop.press({ key: "l" });
  await w.clock.settle();
  expect(focusRequests(w.logs).at(-1)).toBe("l");
  await desktop.press({ key: "l" });
  await desktop.press({ key: "notepad-plan-other" });
  await w.clock.settle();
  expect(focusRequests(w.logs).at(-1)).toBe("notepad-section-learnings");
  expect(topRows(await desktop.drawn()).slice(1).map(textOf)[0]).toBe("other · 1 note");
  await desktop.unmount();
});

test("on VS Code each section row and plan is a Button named for what it opens", async ($, on) => {
  const w = world(on, FILES);
  await $.command.run(run(""));
  w.surfaces = ["vscode"];
  const ui = await $.ui.mount(pane("vscode", PAGE_120));
  await ui.press({ key: "4" });
  const labels = async () => (await ui.findAll({ type: "Button" })).flatMap((found) => (found.key?.startsWith("notepad-") === true ? [found.props["label"]] : []));
  expect(await labels()).toEqual(["Learnings: 2 notes", "Issues: 1 note"]);
  await ui.press({ key: "l" });
  expect(await labels()).toEqual(["sample", "other"]);
  await ui.press({ key: "l" });
  await ui.unmount();
});

test("OMCA_GLYPHS=ascii draws the notes' rows, marks, separators and masks from the ASCII set", async ($, on) => {
  world(on, FILES, {}, { OMCA_GLYPHS: "ascii" });
  const size: Size = { columns: 80, rows: 40, placement: "inline" };
  const ui = await open($, size);
  const width = widthOf(size);
  const drawn = await body(ui, size);

  expect(drawn.slice(0, 5)).toEqual([
    "sample - 3 notes - 1 masked",
    sectionRow("* Learnings  2 notes", LISTED_AT, width),
    sectionRow("* Issues     1 note", ISSUE_AT, width),
    "o Decisions  nothing yet",
    "o Problems   nothing yet",
  ]);
  expect(drawn.filter((row) => !isAscii(row))).toEqual([]);

  await ui.press({ key: "notepad-section-issues" });
  const page = await body(ui, size);
  expect(page[0]).toBe("sample - Issues - 1 note - 1 masked");
  expect(await ui.find({ type: "Text", text: "API_TOKEN=<masked>" })).toBeDefined();
  expect(page.filter((row) => !isAscii(row))).toEqual([]);
  await ui.unmount();
});

test("every notepad row fits the body less the gutter at each size and surface on the index, the page, finding and picking, with only b, f, w and l as keys", async ($, on) => {
  const w = world(on, FILES);
  await $.command.run(run(""));

  for (const size of SIZES) {
    for (const surface of ["terminal", "desktop"] as const) {
      const room = usableColumns(bodyColumns(size));
      const ui = await $.ui.mount(pane(surface, size));
      await ui.press({ key: "4" });
      const fits = async (what: string) => {
        // The first row is the pane's tab bar.
        for (const child of topRows(await ui.drawn()).slice(1)) expect(cellsAcross(child), `${size.columns} ${size.placement} ${surface} ${what}`).toBeLessThanOrEqual(room);
      };
      await fits("index");
      expect(await hotkeys(ui)).toEqual(["f", "l"]);
      await ui.press({ key: "f" });
      await ui.input({ key: "notepad-find", text: "ledger" });
      await fits("index finding");
      expect(await hotkeys(ui)).toEqual(["f", "l", "w"]);
      await ui.press({ key: "notepad-section-learnings" });
      await fits("page finding");
      expect(await hotkeys(ui)).toEqual(["b", "f", "w"]);
      await ui.press({ key: "w" });
      await fits("page");
      expect(await hotkeys(ui)).toEqual(["b", "f"]);
      await ui.press({ key: "b" });
      await ui.press({ key: "l" });
      await fits("picking");
      await ui.press({ key: "l" });
      await w.clock.settle();
      await ui.unmount();
    }
  }
});

test("with Find open the header drops its masked count, then shortens to match, instead of ending in a cut", async ($, on) => {
  const w = world(on, FILES);
  const found = async (size: Size) => {
    const ui = await open($, size);
    await ui.press({ key: "f" });
    await w.clock.settle();
    await ui.input({ key: "notepad-find", text: "ledger", kind: "change" });
    const row = await header(ui, size);
    await ui.unmount();
    return row;
  };
  expect(await found({ columns: 120, rows: 40, placement: "inline" })).toBe("sample · 1 of 3 notes match · 1 masked");
  expect(await found({ columns: 42, rows: 40, placement: "inline" })).toBe("sample · 1 of 3 notes match");
  expect(await found({ columns: 32, rows: 40, placement: "inline" })).toBe("sample · 1 of 3 match");
});

test("submitting the Find field only submits: the query and the filtered view stay, and the Clear key was there while typing", async ($, on) => {
  const w = world(on, FILES);
  const ui = await open($, DOCK_200);
  const keys = () => hotkeys(ui);
  await ui.press({ key: "f" });
  await w.clock.settle();
  expect(await keys()).toEqual(["f", "l", "w"]);
  await ui.input({ key: "notepad-find", text: "ledger", kind: "change" });
  expect(await keys()).toEqual(["f", "l", "w"]);

  await ui.input({ key: "notepad-find", text: "ledger", kind: "submit" });
  expect(await ui.find({ key: "notepad-find" })).toBeUndefined();
  expect(await ui.find({ key: "notepad-plan-sample" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: "Find: ledger" })).toBeDefined();
  expect(await header(ui, DOCK_200)).toBe("sample · 1 of 3 notes match · 1 masked");
  expect(await keys()).toEqual(["f", "l", "w"]);

  await ui.press({ key: "f" });
  await w.clock.settle();
  expect((await ui.find({ key: "notepad-find" }))?.props).toMatchObject({ value: "ledger" });
  await ui.unmount();
});

test("l lists the plans, the newest first, and picking one shows its notes until another is picked", async ($, on) => {
  const w = world(on, FILES);
  const ui = await open($, DOCK_200);

  await ui.press({ key: "notepad-section-learnings" });
  await ui.press({ key: "b" });
  await ui.press({ key: "l" });
  await w.clock.settle();
  const picker = await body(ui, DOCK_200);
  expect(picker.slice(0, 4)).toEqual(["Notes by plan", "", "sample", "other"]);
  expect(picker.at(-1)).toBe(`l: Back${"newest first".padStart(widthOf(DOCK_200) - "l: Back".length)}`);
  expect((await ui.find({ key: "notepad-plan-sample" }))?.props).toMatchObject({ label: "sample", autoFocus: true });
  expect((await ui.find({ key: "notepad-plan-other" }))?.props["autoFocus"]).toBeUndefined();
  expect(nodeByKey(await ui.drawn(), "cells-notepad-plan-sample")?.props?.["backgroundColor"]).toBe("selectionBg");
  expect(focusRequests(w.logs).at(-1)).toBe("notepad-plan-sample");

  await ui.press({ key: "notepad-plan-other" });
  expect(await header(ui, DOCK_200)).toBe("other · 1 note");
  write(w, `${PADS}/sample/problems.md`, "\n## 2026-10-02T12:00:00Z\n\nA new problem.\n");
  await w.clock.advance(2000);
  await ui.redraw();
  expect(await header(ui, DOCK_200)).toBe("other · 1 note");
  expect((await body(ui, DOCK_200)).slice(2, 6)).toEqual([
    sectionRow("● Learnings  1 note", Date.UTC(2026, 9, 1, 10, 0, 0), widthOf(DOCK_200)),
    "○ Issues     nothing yet",
    "○ Decisions  nothing yet",
    "○ Problems   nothing yet",
  ]);
  await ui.press({ key: "notepad-section-learnings" });
  expect(await ui.find({ type: "Text", text: "The other plan's ledger note." })).toBeDefined();
  await ui.press({ key: "b" });

  await ui.press({ key: "l" });
  await ui.press({ key: "notepad-plan-sample" });
  expect(await header(ui, DOCK_200)).toBe("sample · 4 notes · 1 masked");
  await ui.unmount();
});

test("with no notepad anywhere the tab says what notes are for, and an empty notepad says nothing is written down", async ($, on) => {
  const w = world(on, {});
  const ui = await open($, DOCK_200);
  const [mascot, words] = childrenOf(nodeByKey(await ui.drawn(), "empty") ?? { type: "Box" }).filter(isNode);
  expect(childrenOf(mascot ?? { type: "Box" }).filter(isNode).map((child) => child.type)).toEqual(["Image"]);
  expect(childrenOf(words ?? { type: "Box" }).map(textOf)).toEqual([
    "No notes yet",
    "While a plan runs, agents write down what they learn, decide and get stuck on. Their notes show here, and the next agent reads them.",
  ]);

  write(w, `${PADS}/sample/learnings.md`, "");
  await w.clock.advance(2000);
  await ui.redraw();
  expect((await body(ui, DOCK_200)).filter((row) => row !== "")).toEqual(["sample · 0 notes", "Nothing is written down for this plan yet."]);
  expect(await hotkeys(ui)).toEqual([]);

  write(w, `${PADS}/older/learnings.md`, "\n## 2026-10-01T10:00:00Z\n\nAn older note.\n");
  // Written again, so `sample` stays the newer of the two.
  write(w, `${PADS}/sample/learnings.md`, "");
  touchDir(w, PADS, 5_000);
  await w.clock.advance(2000);
  await ui.redraw();
  expect(await header(ui, DOCK_200)).toBe("sample · 0 notes");
  expect(await hotkeys(ui)).toEqual(["l"]);
  await ui.unmount();
});

test("a section that cannot be read says so", async ($, on) => {
  on("fs.read", { path: /problems\.md$/ }, () => ({ deny: "EACCES: permission denied" }));
  world(on, { [`${PADS}/sample/problems.md`]: "\n## 2026-10-02T12:00:00Z\n\nA problem.\n" });
  const ui = await open($, DOCK_200);
  const [error] = await body(ui, DOCK_200);
  expect(error).toStartWith("✗ Could not read the notepad: ");
  expect((await ui.find({ type: "Text", text: error ?? "" }))?.props).toEqual({ color: "error" });
  await ui.unmount();
});

test("a registry on disk changes nothing: the tab reads no binding", async ($, on) => {
  const registry = `${ROOT}/.omca/state/boulder.json`;
  const w = world(on, { [registry]: "{ not json", ...FILES });
  const ui = await open($, DOCK_200);
  expect(await header(ui, DOCK_200)).toBe("sample · 3 notes · 1 masked");
  expect(w.reads).not.toContain(registry);
  await ui.unmount();
});

test("the tab opens on the most recently written notepad, not the first name", async ($, on) => {
  world(on, {
    [`${PADS}/alpha/learnings.md`]: "\n## 2026-10-01T10:00:00Z\n\nThe older note.\n",
    [`${PADS}/zeta/learnings.md`]: "\n## 2026-10-02T10:00:00Z\n\nThe newer note.\n",
  });
  const ui = await open($, DOCK_200);
  expect(await header(ui, DOCK_200)).toBe("zeta · 1 note");
  await ui.unmount();
});

test("idle ticks list no notepad directory but the shown one, and the ranking is listed again only when .omca/notepads moves", async ($, on) => {
  const w = world(on, { [`${PADS}/alpha/learnings.md`]: "\n## 2026-10-01T10:00:00Z\n\nThe older note.\n", ...FILES });
  const ui = await open($, DOCK_200);
  const listed = () => w.lists.splice(0);
  expect(listed()).toContain(`${PADS}/alpha`);

  await w.clock.advance(6000);
  expect(listed().filter((path) => path !== `${PADS}/sample`)).toEqual([]);

  touchDir(w, PADS, 5_000);
  await w.clock.advance(2000);
  expect(listed()).toContain(`${PADS}/alpha`);
  await ui.unmount();
});

test("the ranking takes a notepad written since .omca/notepads moved, and a write that left the directory alone waits for it", async ($, on) => {
  const w = world(on, {
    [`${PADS}/alpha/learnings.md`]: "\n## 2026-10-01T10:00:00Z\n\nThe older note.\n",
    [`${PADS}/zeta/learnings.md`]: "\n## 2026-10-02T10:00:00Z\n\nThe newer note.\n",
  });
  const ui = await open($, DOCK_200);
  const headed = async () => {
    await w.clock.advance(2000);
    await ui.redraw();
    return await header(ui, DOCK_200);
  };
  expect(await headed()).toBe("zeta · 1 note");

  for (let count = 0; count < 3; count++) write(w, `${PADS}/fresh/learnings.md`, "\n## 2026-10-02T12:00:00Z\n\nJust written.\n");
  expect(await headed()).toBe("zeta · 1 note");

  touchDir(w, PADS, 5_000);
  expect(await headed()).toBe("fresh · 1 note");
  await ui.unmount();
});

test("the shown notepad shows a new entry while .omca/notepads does not move", async ($, on) => {
  const w = world(on, FILES);
  const ui = await open($, DOCK_200);
  const headed = async () => {
    await w.clock.advance(2000);
    await ui.redraw();
    return await header(ui, DOCK_200);
  };
  expect(await headed()).toBe("sample · 3 notes · 1 masked");

  write(w, `${PADS}/sample/problems.md`, "\n## 2026-10-02T12:00:00Z\n\nA new problem.\n");
  expect(await headed()).toBe("sample · 4 notes · 1 masked");
  await ui.unmount();
});
