import { type Engine, expect, type Mounted as MountedPane } from "claude-code/testing";
import { displayWidth, padEnd, sinceText, usableColumns } from "../../src/core/ui-kit.ts";
import { test } from "./kit.ts";
import {
  bodyColumns,
  cellsAcross,
  childrenOf,
  focusRequests,
  isAscii,
  isNode,
  LEDGER,
  type Node,
  nodeByKey,
  pane,
  resettableState,
  ROOT,
  run,
  SIZES,
  textOf,
  type Size,
  topRows,
  world,
  write,
} from "./world.ts";

const SURFACES = ["terminal", "desktop"] as const;
// The mascot stands in the 6 cells before the words, with a 2-cell gap.
const NO_CHECKS = ["No checks yet", "Every test, build and lint that Claude or an agent runs is kept here with its result. Ask Claude to run the tests to log the first one."].map((row) => `${" ".repeat(8)}${row}`);

const TOKEN = `ghp_${"a1B2c3D4".repeat(5)}`;
const BEARER = `Bearer ${"x9".repeat(10)}`;
const FAILING_OUTPUT = ["(fail) the ledger draws", "  expected 3", "  received 4", "at ledger.test.ts:40", "1 fail", "41 pass", "Ran 42 tests", "exit 1", "done", "end"].join("\n");

const local = (day: number, hour: number, minute: number) => new Date(2026, 9, day, hour, minute, 0).toISOString();

const evidence = (type: string, command: string, exit: number, timestamp: string, by: string, snippet: string) => ({
  type,
  command,
  exit_code: exit,
  output_snippet: snippet,
  timestamp,
  verified_by: by,
});

const RUNS = [
  evidence("build", "bun run build", 0, local(1, 9, 0), "oh-my-claudeagent:executor", "built in 1.2 s"),
  evidence("lint", "just lint", 1, local(1, 9, 30), "oh-my-claudeagent:explorer", "src/core/evidence.ts:12 unused import"),
  evidence("test", "just test-mod", 1, local(2, 10, 0), "oh-my-claudeagent:executor", FAILING_OUTPUT),
  evidence("test", `curl -H 'Authorization: ${BEARER}' https://ci.example/run && just test`, 0, local(2, 10, 20), "oh-my-claudeagent:executor", `pushed with token=${TOKEN}\n42 pass`),
  evidence("manual", "bun scripts/qa/visual.ts evidence", 0, local(2, 11, 0), "orchestrator", ""),
  evidence("final_verification", "just ci", 0, local(2, 11, 45), "orchestrator", "COMPLETE"),
];

const FILES = { [LEDGER]: JSON.stringify({ entries: RUNS }) };
// The time the world's clock starts at.
const NOW = Date.UTC(2026, 9, 2, 12, 0, 0);
const ago = (day: number, hour: number, minute: number) => sinceText(NOW - new Date(2026, 9, day, hour, minute).getTime());
// One check's history: its runs and state at the left, the age of its newest run at the right edge.
const checkRow = (left: string, since: string, width: number) => `${padEnd(left, width - since.length)}${since}`;
// The checks in one row, where the pane is too short for a row each.
const SUMMARY = "✗ lint  ✓ manual  ✓ test  ✓ build";

// The drawing as text, one entry per terminal row: a Code block's
// lines are marked `│`, an Input is bracketed, a row Box lays its children side by side, and a
// Button with children reads as them, less the padding that fills its row.
function lines(element: unknown): string[] {
  if (typeof element === "string") return [element];
  if (!isNode(element)) return [];
  const props = element.props ?? {};
  switch (element.type) {
    case "Text":
      return [childrenOf(element).map((child) => lines(child).join("")).join("")];
    case "Button":
      if (childrenOf(element).length > 0) return [childrenOf(element).map((child) => lines(child).join("")).join("").trimEnd()];
      return [props["hotkey"] === undefined ? String(props["label"]) : `${String(props["hotkey"])}: ${String(props["label"])}`];
    case "Code":
      return String(props["source"]).split("\n").map((line) => `│${line}`);
    case "Input":
      return [`[${String(props["label"])}: ${String(props["value"]) || String(props["placeholder"])}]`];
    case "Box": {
      const children = childrenOf(element);
      const clip = props["overflow"] === "hidden" ? props["height"] : undefined;
      if (typeof clip === "number") {
        const stacked = children.flatMap(lines);
        return Array.from({ length: clip }, (_, row) => stacked[row] ?? "");
      }
      if (props["flexDirection"] === "row") {
        const columns = children.map(lines);
        const widths = children.map((child, index) => {
          const fixed = isNode(child) ? child.props?.["width"] : undefined;
          return typeof fixed === "number" ? fixed : Math.max(0, ...(columns[index] ?? []).map(displayWidth));
        });
        const gap = " ".repeat(typeof props["columnGap"] === "number" ? props["columnGap"] : 0);
        const height = Math.max(1, ...columns.map((column) => column.length));
        return Array.from({ length: height }, (_, row) =>
          columns.map((column, index) => padEnd(column[row] ?? "", widths[index] ?? 0)).join(gap).trimEnd(),
        );
      }
      const inset = (name: string) => (typeof props[name] === "number" ? props[name] : 0);
      const pad = " ".repeat(Math.max(0, inset("paddingLeft") + inset("marginLeft")));
      return children.flatMap(lines).map((line) => `${pad}${line}`);
    }
    default:
      return [];
  }
}

type Run = { text: string; color?: unknown; backgroundColor?: unknown; bold?: unknown; dimColor?: unknown };

// A line's runs as drawn: each piece's text and the styles it carries.
function runsOf(row: Node | undefined): Run[] {
  return (row === undefined ? [] : childrenOf(row)).flatMap((piece) => {
    if (!isNode(piece)) return [];
    const { color, backgroundColor, weight, dimColor } = piece.props ?? {};
    const bold = weight === "semibold" ? true : undefined;
    return [
      {
        text: childrenOf(piece).join(""),
        ...(color === undefined ? {} : { color }),
        ...(backgroundColor === undefined ? {} : { backgroundColor }),
        ...(bold === undefined ? {} : { bold }),
        ...(dimColor === undefined ? {} : { dimColor }),
      },
    ];
  });
}

type Mounted = MountedPane<"terminal", "Pane">;

async function openEvidence($: Engine, size: Size): Promise<Mounted> {
  await $.command.run(run("", size.columns));
  const ui = await $.ui.mount(pane("terminal", size));
  await ui.press({ key: "3" });
  await ui.redraw();
  return ui;
}

const DOCK_120: Size = { columns: 120, rows: 40, placement: "dock" };
const INLINE_80: Size = { columns: 80, rows: 40, placement: "inline" };
const DOCK_210: Size = { columns: 210, rows: 50, placement: "dock" };
// A dock 88 body columns wide, the inline tier just under the split.
const DOCK_190: Size = { columns: 190, rows: 50, placement: "dock" };
// The tab row and, in a pane of 20 body rows or more, the rule and the blank row under it.
const CHROME = { [DOCK_120.columns]: 3, [INLINE_80.columns]: 1, [DOCK_210.columns]: 3, [DOCK_190.columns]: 3 } as const;
// The pane's rows as its root column holds them, so the terminal's gutter at the left is not part of a row.
const paneRows = async (ui: Mounted) => topRows(await ui.drawn()).flatMap(lines);
const body = async (ui: Mounted, size: Size) => (await paneRows(ui)).slice(CHROME[size.columns] ?? 0);
const blanks = (count: number) => Array.from({ length: count }, () => " ");
const SCROLL = { component: "Pane", requestId: "omca", offset: 0, origin: { kind: "person" } } as const;
const ring = ($: Engine, element: string) => $.ui.focus({ component: "Pane", requestId: "omca", element, origin: { kind: "person" } });

// A terminal or desktop row is a Button; the terminal's holds a Box, filled while the row is the current one, around one Text of pieces.
const cells = (element: unknown): Node[] => {
  if (!isNode(element)) return [];
  return String(element.props?.["key"]).startsWith("cells-entry-") ? [element] : childrenOf(element).flatMap(cells);
};
const rowRuns = (tree: unknown, index: number): Run[] => runsOf(childrenOf(nodeByKey(tree, `cells-entry-${index}`) ?? { type: "Box" })[0] as Node | undefined);
const filled = async (ui: Mounted) => cells(await ui.drawn()).filter((box) => box.props?.["backgroundColor"] === "selectionBg");
const selected = async (ui: Mounted) => (await filled(ui)).map((box) => String(box.props?.["key"]).slice("cells-".length));
const selectedRow = async (ui: Mounted) => (await filled(ui)).flatMap(lines).join("");

test("narrow: a history row per check, failing first, then the day-grouped timeline and the focused entry opened under its row", async ($, on) => {
  world(on, FILES);
  const ui = await openEvidence($, DOCK_120);
  expect(await body(ui, DOCK_120)).toEqual([
    checkRow("lint    ▂    ✗ failing   just lint", ago(1, 9, 30), 50),
    checkRow("manual  ▆    ✓ passing   bun scripts/qa/…", ago(2, 11, 0), 50),
    checkRow("test    ▂ ▆  ✓ passing   curl -H 'Author…", ago(2, 10, 20), 50),
    checkRow("build   ▆    ✓ passing   bun run build", ago(1, 9, 0), 50),
    " ",
    "Today ────────────────────────────────────────────",
    "✓  11:45  final   just ci",
    "    │COMPLETE",
    "    2026-10-02 11:45:00 · ◆ orchestrator",
    "✓  11:00  manual  bun scripts/qa/v…ual.ts evidence",
    "✓  10:20  test    curl -H 'Authori…un && just test",
    "✗  10:00  test    just test-mod",
    "Thu 2026-10-01 ───────────────────────────────────",
    "✗  09:30  lint    just lint",
    "✓  09:00  build   bun run build",
    ...blanks(17),
    "t: Type  x: Fails  f: Find  c: Copy  r: Rerun",
    " ",
  ]);
  const rows = topRows(await ui.drawn()).slice(CHROME[DOCK_120.columns]);
  const tones = (row: unknown) => runsOf(row as Node).filter((run) => /^[▆▂✓✗]$/.test(run.text)).map((run) => [run.text, run.color]);
  expect(tones(rows[2])).toEqual([["▂", "error"], ["▆", "success"], ["✓", "success"]]);
  expect(tones(rows[0])).toEqual([["▂", "error"], ["✗", "error"]]);
  await ui.unmount();
});

test("each check's runs stand as bars in the order they ran, the failing checks first and then the ones run last, the final verification left out", async ($, on) => {
  const at = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
  const logged = (type: string, command: string, exit: number, minutes: number) => evidence(type, command, exit, at(minutes), "executor", "ok");
  const entries = [
    logged("manual", "bun qa", 1, 2 * 1440),
    logged("lint", "just lint", 0, 240),
    logged("test", "just test", 1, 200),
    logged("lint", "just lint", 1, 180),
    logged("test", "just test", 0, 100),
    logged("test", "just test", 0, 5),
    logged("build", "just build", 0, 0),
    logged("final_verification", "just ci", 1, 0),
  ];
  world(on, { [LEDGER]: JSON.stringify({ entries }) });
  const ui = await openEvidence($, DOCK_210);
  expect((await body(ui, DOCK_210)).slice(0, 5)).toEqual([
    checkRow("lint    ▆ ▂    ✗ failing   just lint", "3h ago", 104),
    checkRow("manual  ▂      ✗ failing   bun qa", "2d ago", 104),
    checkRow("build   ▆      ✓ passing   just build", "just now", 104),
    checkRow("test    ▂ ▆ ▆  ✓ passing   just test", "5m ago", 104),
    " ",
  ]);
  await ui.unmount();
});

test("a check's history keeps its newest runs, as many as half the free width holds and never more than twenty", async ($, on) => {
  const entries = Array.from({ length: 25 }, (_, n) => evidence("test", "just test", n < 23 ? 0 : 1, local(2, 9, n), "executor", "ok"));
  world(on, { [LEDGER]: JSON.stringify({ entries }) });
  const bars = async (size: Size) => {
    const ui = await openEvidence($, size);
    const row = (await body(ui, size))[0] ?? "";
    await ui.unmount();
    return row.slice(0, row.indexOf("✗")).replace(/^test\s+/, "").trimEnd();
  };
  expect(await bars(DOCK_120)).toBe(`${"▆ ".repeat(5)}▂ ▂`);
  expect(await bars(DOCK_210)).toBe(`${"▆ ".repeat(18)}▂ ▂`);
});

test("a screen reader gets each check's history in words, and no bars", async ($, on) => {
  on("session.info", () => ({ value: { transcriptPath: "", isScreenReader: true } as never }));
  world(on, FILES);
  const ui = await openEvidence($, DOCK_120);
  expect((await body(ui, DOCK_120)).slice(0, 5)).toEqual([
    "lint: failing, 0 of 1 run passed",
    "manual: passing, 1 of 1 run passed",
    "test: passing, 1 of 2 runs passed",
    "build: passing, 1 of 1 run passed",
    " ",
  ]);
  expect(JSON.stringify(await ui.drawn())).not.toMatch(/[▆▂]/);
  await ui.unmount();
});

test("standard: a short pane puts the checks in one row, names each agent, and shows the command again only when its row cut it", async ($, on) => {
  world(on, FILES);
  const ui = await openEvidence($, INLINE_80);
  expect(await body(ui, INLINE_80)).toEqual([
    SUMMARY,
    "Today ──────────────────────────────────────────────────────────────────",
    "✓  11:45  final   just ci                                 ◆ orchestrator",
    "    │COMPLETE",
    "    2026-10-02 11:45:00 · ◆ orchestrator",
    "✓  11:00  manual  bun scripts/qa/visual.ts evidence       ◆ orchestrator",
    "✓  10:20  test    curl -H 'Authorizat…e/run && just test  ◆ executor",
    "✗  10:00  test    just test-mod                           ◆ executor",
    "  ↓ 2 more",
    "t: Type  x: Failures only  f: Find  c: Copy  r: Rerun             1 of 6",
    " ",
  ]);

  await $.ui.scroll({ ...SCROLL, by: 2, bodyRows: 10, contentRows: 11 });
  expect((await body(ui, INLINE_80)).slice(1, 10)).toEqual([
    "  ↑ 1 more",
    "Today ──────────────────────────────────────────────────────────────────",
    "✓  11:00  manual  bun scripts/qa/visual.ts evidence       ◆ orchestrator",
    "✓  10:20  test    curl -H 'Authorizat…e/run && just test  ◆ executor",
    "    │curl -H 'Authorization: Bearer ‹masked›' https://ci.example/run &&",
    "    │just test",
    "    2026-10-02 10:20:00 · ◆ executor · 2 secrets masked",
    "  ↓ 3 more",
    "t: Type  x: Failures only  f: Find  c: Copy  r: Rerun             3 of 6",
  ]);
  expect(await selected(ui)).toEqual(["entry-3"]);
  await ui.unmount();
});

test("wide: the list beside the focused run in full, which follows the focus", async ($, on) => {
  world(on, FILES);
  const ui = await openEvidence($, DOCK_210);
  const shown = await body(ui, DOCK_210);
  expect(shown.slice(0, 4)).toEqual([
    checkRow("lint    ▂    ✗ failing   just lint", ago(1, 9, 30), 104),
    checkRow("manual  ▆    ✓ passing   bun scripts/qa/visual.ts evidence", ago(2, 11, 0), 104),
    checkRow("test    ▂ ▆  ✓ passing   curl -H 'Authorization: Bearer ‹masked›' https://ci.example/run && ju…", ago(2, 10, 20), 104),
    checkRow("build   ▆    ✓ passing   bun run build", ago(1, 9, 0), 104),
  ]);
  expect(shown.slice(5, 13)).toEqual([
    "Today ─────────────────────────────────────────────────  ✓ Final verification passed ───────────────────",
    "✓  11:45  final   just ci                                exit 0 · 2026-10-02 11:45:00 · ◆ orchestrator",
    "✓  11:00  manual  bun scripts/qa/visual.ts evidence      names no task",
    "✓  10:20  test    curl -H 'Authoriza…e/run && just test",
    "✗  10:00  test    just test-mod                          Command",
    "Thu 2026-10-01 ────────────────────────────────────────  │just ci",
    "✗  09:30  lint    just lint",
    "✓  09:00  build   bun run build                          Output",
  ]);
  expect(shown.slice(-2)).toEqual([`${padEnd("t: Type  x: Failures only  f: Find  c: Copy  r: Rerun", 98)}1 of 6`, " "]);

  await $.ui.scroll({ ...SCROLL, by: 3, bodyRows: 46, contentRows: 47 });
  expect((await body(ui, DOCK_210)).slice(5, 25).map((row) => row.slice(57))).toEqual([
    "✗ Test run failed ─────────────────────────────",
    "exit 1 · 2026-10-02 10:00:00 · ◆ executor",
    "",
    "Command",
    "│just test-mod",
    "",
    "Output",
    "│(fail) the ledger draws",
    "│  expected 3",
    "│  received 4",
    "│at ledger.test.ts:40",
    "│1 fail",
    "│41 pass",
    "│Ran 42 tests",
    "│exit 1",
    "│done",
    "│end",
    "",
    "",
    "",
  ]);
  const split = childrenOf(nodeByKey(await ui.drawn(), "split") ?? { type: "Box" }).filter(isNode);
  expect(split.map((column) => column.props)).toEqual([
    { flexDirection: "column", width: 55 },
    { flexDirection: "column", width: 47 },
  ]);
  const heading = childrenOf(split[1] ?? { type: "Box" })[0];
  expect(runsOf(heading as Node).find((run) => run.text === "✗")?.color).toBe("error");
  expect(nodeByKey(await ui.drawn(), "detail-2")).toBeUndefined();
  await ui.unmount();
});

test("the selection follows the focus ring: the row it lands on fills and is the one shown, and a key outside the rows leaves it", async ($, on) => {
  world(on, FILES);
  const ui = await openEvidence($, DOCK_210);
  const heading = async () => (await body(ui, DOCK_210)).map((row) => row.slice(57)).find((row) => /^[✓✗] .* (passed|failed) /.test(row))?.replace(/ ─+$/, "");
  expect(await selected(ui)).toEqual(["entry-5"]);

  await ring($, "entry-2");
  expect(await selected(ui)).toEqual(["entry-2"]);
  expect(await heading()).toBe("✗ Test run failed");
  expect((await body(ui, DOCK_210)).at(-2)).toEndWith(" 4 of 6");
  expect((await ui.find({ key: "entry-2" }))?.props["autoFocus"]).toBe(true);
  expect((await ui.find({ key: "entry-5" }))?.props["autoFocus"]).toBeUndefined();

  await ring($, "c");
  expect(await selected(ui)).toEqual(["entry-2"]);
  await ui.unmount();

  const stacked = await openEvidence($, DOCK_120);
  await ring($, "entry-1");
  expect(await selected(stacked)).toEqual(["entry-1"]);
  expect(nodeByKey(await stacked.drawn(), "detail-1")).toBeDefined();
  expect(nodeByKey(await stacked.drawn(), "detail-2")).toBeUndefined();
  await stacked.unmount();
});

test("rows lead with the outcome glyph in its tone, the type a muted word but the final verification bold, the program bold, masks dim, and the agent's glyph in its identity color", async ($, on) => {
  world(on, FILES);
  const ui = await openEvidence($, DOCK_190);
  const tree = await ui.drawn();
  expect(rowRuns(tree, 3)).toEqual([
    { text: "✓", color: "success" },
    { text: "  " },
    { text: "10:20", color: "inactive" },
    { text: "  " },
    { text: "test  ", color: "inactive" },
    { text: "  " },
    { text: "curl", bold: true },
    { text: " -H 'Authorization: B…example/run && just test" },
    { text: "" },
    { text: "  " },
    { text: "◆", color: "green_FOR_SUBAGENTS_ONLY" },
    { text: " executor    ", color: "inactive" },
  ]);
  expect((await ui.find({ key: "entry-3" }))?.props).toEqual({ key: "entry-3", label: "curl -H 'Authorization: Bearer ‹masked›' https://ci.example/run && just test", plain: true });
  expect(["entry-0", "entry-1", "entry-4"].map((key) => rowRuns(tree, Number(key.slice(-1)))[0])).toEqual([
    { text: "✓", color: "success" },
    { text: "✗", color: "error" },
    { text: "✓", color: "success" },
  ]);
  expect(rowRuns(tree, 1)[4]).toEqual({ text: "lint  ", color: "inactive" });
  expect(rowRuns(tree, 1).at(-1)).toEqual({ text: " explorer    ", color: "inactive" });
  expect(rowRuns(tree, 5)[4]).toEqual({ text: "final ", color: "text", bold: true });
  expect(await selected(ui)).toEqual(["entry-5"]);

  await $.ui.scroll({ ...SCROLL, by: 2, bodyRows: 46, contentRows: 47 });
  const opened = await ui.drawn();
  expect(await selected(ui)).toEqual(["entry-3"]);
  const meta = childrenOf(nodeByKey(opened, "detail-3") ?? { type: "Box" }).at(-1);
  expect(lines(meta)).toEqual(["2026-10-02 10:20:00 · ◆ executor · 2 secrets masked"]);
  expect(isNode(meta) ? childrenOf(meta).map((piece) => (isNode(piece) ? piece.props?.["color"] : undefined)) : []).toEqual([
    "inactive",
    "inactive",
    "green_FOR_SUBAGENTS_ONLY",
    "inactive",
    "inactive",
    "inactive",
  ]);
  await ui.unmount();
});

test("the card wraps a long command at its spaces, keeping every character", async ($, on) => {
  const command = "bun test src/parser.spec.ts --reporter=junit --reporter-outfile=report.xml --timeout 5000";
  const entries = [
    evidence("test", command, 0, local(2, 9, 0), "executor", "ok"),
    evidence("final_verification", "just ci", 0, local(2, 10, 0), "orchestrator", "COMPLETE"),
  ];
  world(on, { [LEDGER]: JSON.stringify({ entries }) });
  const ui = await openEvidence($, DOCK_210);
  await $.ui.scroll({ ...SCROLL, by: 1, bodyRows: 46, contentRows: 47 });
  const card = childrenOf(nodeByKey(await ui.drawn(), "split") ?? { type: "Box" }).filter(isNode)[1];
  const codes = (node: Node): Node[] => (node.type === "Code" ? [node] : childrenOf(node).flatMap((child) => (isNode(child) ? codes(child) : [])));
  expect(codes(card ?? { type: "Box" }).map((code) => code.props)).toEqual([
    ...["bun test src/parser.spec.ts --reporter=junit", "--reporter-outfile=report.xml --timeout 5000"].map((source) => ({ source, language: "bash" })),
    { source: "ok" },
  ]);
  await ui.unmount();
});

test("a final verification's card names its task, or says it names none; other runs say nothing of tasks", async ($, on) => {
  const named = { ...evidence("final_verification", "just ci", 0, local(2, 10, 0), "orchestrator", "COMPLETE"), task_id: "7" };
  const entries = [evidence("test", "just test", 0, local(2, 9, 0), "executor", "ok"), evidence("final_verification", "just ci", 1, local(2, 9, 30), "orchestrator", "FAILED"), named];
  world(on, { [LEDGER]: JSON.stringify({ entries }) });
  const ui = await openEvidence($, DOCK_210);
  const facts = async () => (await body(ui, DOCK_210)).slice(4, 6).map((row) => row.slice(57)).join(" ");
  expect(await facts()).toContain("Task #7");
  await ui.press({ key: "entry-1" });
  expect(await facts()).toContain("names no task");
  await ui.press({ key: "entry-0" });
  const plain = await facts();
  expect(plain).not.toContain("Task #");
  expect(plain).not.toContain("names no task");
  await ui.unmount();
});

const OPENED_REGION = "evidence-opened";
const TALL_OUTPUT = Array.from({ length: 80 }, (_, n) => `output line ${n + 1}`).join("\n");
const TALL_RUNS = [evidence("lint", "just lint", 0, local(1, 9, 0), "executor", "clean"), evidence("test", "just test", 1, local(2, 10, 0), "executor", TALL_OUTPUT)];
// The split starts under the tab bar's three rows, the two checks' history and its blank row. The list is 55 cells wide, then a 2-cell gap.
const SPLIT_TOP = 3 + 3;
const CARD_AT = { column: 55 + 2 + 8, row: SPLIT_TOP + 3 };
const LIST_AT = { column: 10, row: SPLIT_TOP + 1 };
const tick = ($: Engine, by: number, pointer: { column: number; row: number }) => $.ui.scroll({ ...SCROLL, by, bodyRows: 46, contentRows: 47, pointer });

// The region's cues are its Text children; the one above counts the rows scrolled past.
async function cardOf(ui: Mounted) {
  const region = nodeByKey(await ui.drawn(), OPENED_REGION);
  const cues = childrenOf(region ?? { type: "Box" })
    .filter((child) => isNode(child) && child.type === "Text")
    .flatMap(lines)
    .map((cue) => cue.trim());
  return {
    height: Number(region?.props?.["height"]),
    offset: Number(/^↑ (\d+) more$/.exec(cues[0] ?? "")?.[1] ?? 0),
    shown: lines(region),
    cues,
  };
}

test("a wheel tick over the card scrolls only the card; over the list it moves the focus and puts the card back at its top", async ($, on) => {
  world(on, { [LEDGER]: JSON.stringify({ entries: TALL_RUNS }) });
  const ui = await openEvidence($, DOCK_210);
  const status = async () => (await body(ui, DOCK_210)).at(-2)?.replace(/^.*Rerun\s+/, "");
  const first = await cardOf(ui);
  expect(first.offset).toBe(0);
  expect(first.cues).toEqual(["↓ more · wheel to scroll"]);
  expect(await status()).toBe("1 of 2");

  await tick($, 3, CARD_AT);
  const scrolled = await cardOf(ui);
  expect(scrolled.offset).toBe(3);
  expect(scrolled.cues).toEqual(["↑ 3 more", "↓ more · wheel to scroll"]);
  expect(scrolled.shown[1]).toBe(first.shown[3]);
  expect(await status()).toBe("1 of 2");

  await tick($, 1, LIST_AT);
  expect(await status()).toBe("2 of 2");
  expect(await cardOf(ui)).toMatchObject({ offset: 0, cues: [] });
  await tick($, -1, LIST_AT);
  expect(await status()).toBe("1 of 2");
  expect(await cardOf(ui)).toMatchObject({ offset: 0, cues: ["↓ more · wheel to scroll"] });
  await ui.unmount();
});

test("pressing an entry's row selects it: the card shows that run and starts at its top", async ($, on) => {
  world(on, FILES);
  const ui = await openEvidence($, DOCK_210);
  const cardSide = async () => (await body(ui, DOCK_210)).map((row) => row.slice(57)).find((row) => /^[✓✗] .* (passed|failed) /.test(row))?.replace(/ ─+$/, "");
  expect(await cardSide()).toBe("✓ Final verification passed");
  await ui.press({ key: "entry-2" });
  expect(await cardSide()).toBe("✗ Test run failed");
  expect((await body(ui, DOCK_210)).at(-2)).toEndWith(" 4 of 6");
  expect(await selected(ui)).toEqual(["entry-2"]);
  expect(rowRuns(await ui.drawn(), 2).slice(0, 3)).toEqual([
    { text: "✗", color: "error", bold: true },
    { text: "  ", color: "text", bold: true },
    { text: "10:00", color: "text", bold: true },
  ]);
  await ui.unmount();
});

test("pressing a row puts a scrolled card back at its top, even on the entry already focused", async ($, on) => {
  world(on, { [LEDGER]: JSON.stringify({ entries: TALL_RUNS }) });
  const tall = await openEvidence($, DOCK_210);
  await tick($, 4, CARD_AT);
  expect((await cardOf(tall)).offset).toBe(4);
  await tall.press({ key: "entry-0" });
  expect((await body(tall, DOCK_210)).at(-2)).toEndWith(" 2 of 2");
  await tall.press({ key: "entry-1" });
  expect((await body(tall, DOCK_210)).at(-2)).toEndWith(" 1 of 2");
  expect((await cardOf(tall)).offset).toBe(0);
  await tick($, 4, CARD_AT);
  await tall.press({ key: "entry-1" });
  expect((await cardOf(tall)).offset).toBe(0);
  await tall.unmount();
});

test("an entry's row is one Button: its children draw the glyph, time, type, command and agent, and a press on the row selects the entry", async ($, on) => {
  world(on, FILES);
  const ui = await openEvidence($, DOCK_190);
  const row = await ui.find({ key: "entry-1" });
  expect([row?.type, row?.props["label"], row?.props["plain"]]).toEqual(["Button", "just lint", true]);
  expect(rowRuns(await ui.drawn(), 1)).toEqual([
    { text: "✗", color: "error" },
    { text: "  " },
    { text: "09:30", color: "inactive" },
    { text: "  " },
    { text: "lint  ", color: "inactive" },
    { text: "  " },
    { text: "just", bold: true },
    { text: " lint" },
    { text: " ".repeat(41) },
    { text: "  " },
    { text: "◆", color: "blue_FOR_SUBAGENTS_ONLY" },
    { text: " explorer    ", color: "inactive" },
  ]);
  expect(nodeByKey(await ui.drawn(), "cells-entry-1")?.hover).toEqual({ backgroundColor: "selectionBg" });

  await ui.press({ key: "entry-1" });
  expect(await selected(ui)).toEqual(["entry-1"]);
  expect(rowRuns(await ui.drawn(), 1)[0]).toEqual({ text: "✗", color: "error", bold: true });
  await ui.unmount();
});

test("the terminal and desktop draw an entry as one Button, and VS Code as a Box around a time Button", async ($, on) => {
  const w = world(on, FILES);
  const terminal = await openEvidence($, DOCK_190);
  expect(nodeByKey(await terminal.drawn(), "entry-1")?.type).toBe("Button");
  expect(nodeByKey(await terminal.drawn(), "entry-time-1")).toBeUndefined();
  await terminal.unmount();

  const remote = async (surface: "desktop" | "vscode") => {
    w.surfaces = [surface];
    await $.command.run(run("", DOCK_190.columns));
    const ui = await $.ui.mount(pane(surface, DOCK_190));
    await ui.press({ key: "3" });
    await ui.redraw();
    return ui;
  };
  const desktop = await remote("desktop");
  const desktopRow = nodeByKey(await desktop.drawn(), "entry-1");
  expect([desktopRow?.type, desktopRow?.props?.["label"]]).toEqual(["Button", "just lint"]);
  const texts = childrenOf(desktopRow ?? { type: "Button" });
  expect(texts.every((child) => isNode(child) && child.type === "Text" && child.props?.["mono"] === true)).toBe(true);
  expect(textOf(desktopRow)).toContain("09:30");
  expect(textOf(desktopRow)).toContain("just lint");
  expect(nodeByKey(await desktop.drawn(), "entry-time-1")).toBeUndefined();
  await desktop.press({ key: "entry-1" });
  expect(nodeByKey(await desktop.drawn(), "detail-1")).toBeDefined();
  expect(nodeByKey(await desktop.drawn(), "detail-5")).toBeUndefined();
  await desktop.unmount();

  const vscode = await remote("vscode");
  await vscode.press({ key: "entry-time-1" });
  const vscodeRow = nodeByKey(await vscode.drawn(), "entry-1");
  expect([vscodeRow?.type, vscodeRow?.props?.["backgroundColor"]]).toEqual(["Box", "selectionBg"]);
  const time = nodeByKey(vscodeRow, "entry-time-1");
  expect([time?.type, time?.props?.["label"], childrenOf(time ?? { type: "Button" })]).toEqual(["Button", "09:30", []]);
  await vscode.unmount();
});

test("a run whose output is taller than the card shows the more cue, and every output line is reachable by scrolling", async ($, on) => {
  world(on, { [LEDGER]: JSON.stringify({ entries: TALL_RUNS }) });
  const ui = await openEvidence($, DOCK_210);
  const { height } = await cardOf(ui);
  const seen = new Set<string>();
  const collect = async () => {
    for (const row of (await cardOf(ui)).shown) seen.add(row.trim());
  };
  await collect();
  // Between its two cues the card shows `height - 2` rows, so a tick that long skips none.
  for (let ticks = 0; (await cardOf(ui)).cues.includes("↓ more · wheel to scroll"); ticks += 1) {
    expect(ticks).toBeLessThan(20);
    await tick($, height - 2, CARD_AT);
    await collect();
  }
  const end = await cardOf(ui);
  expect(end.offset).toBeGreaterThan(0);
  expect(end.cues).toEqual([`↑ ${end.offset} more`]);
  expect(end.shown).toHaveLength(height);
  expect(end.shown.at(-1)?.trim()).toBe("│output line 80");
  for (let n = 1; n <= 80; n += 1) expect(seen.has(`│output line ${n}`), `output line ${n}`).toBe(true);
  await tick($, 100, CARD_AT);
  expect((await cardOf(ui)).offset).toBe(end.offset);
  await ui.unmount();
});

test("a mask inside a row's command is drawn dim", async ($, on) => {
  const entries = [evidence("test", `TOKEN=${TOKEN} just test`, 0, local(2, 9, 0), "executor", "ok"), evidence("lint", "just lint", 0, local(2, 10, 0), "executor", "ok")];
  world(on, { [LEDGER]: JSON.stringify({ entries }) });
  const ui = await openEvidence($, INLINE_80);
  expect(rowRuns(await ui.drawn(), 0).slice(6, 9)).toEqual([
    { text: "TOKEN=", bold: true },
    { text: "‹masked›", color: "inactive" },
    { text: " just test" },
  ]);
  await ui.unmount();
});

test("no secret reaches a drawing: the history, rows, labels, the opened run and the card mask it, and Find cannot match it", async ($, on) => {
  const entries = [evidence("lint", "just lint", 0, local(2, 9, 0), "executor", "ok"), evidence("test", `curl -H 'Authorization: ${BEARER}' https://ci.example && TOKEN=${TOKEN} just test`, 1, local(2, 10, 0), "executor", `token=${TOKEN}\nAuthorization: ${BEARER}`)];
  const w = world(on, { [LEDGER]: JSON.stringify({ entries }) });
  for (const size of [DOCK_120, INLINE_80, DOCK_210]) {
    for (const surface of ["terminal", "desktop", "vscode"] as const) {
      w.surfaces = [surface];
      await $.command.run(run("", size.columns));
      const ui = await $.ui.mount(pane(surface, size));
      await ui.press({ key: "3" });
      const tree = JSON.stringify(await ui.drawn());
      const where = `${size.columns} ${surface}`;
      expect(tree, where).toContain("‹masked›");
      expect(tree, where).not.toContain("a1B2c3D4");
      expect(tree, where).not.toContain("x9x9");
      await ui.unmount();
    }
  }

  w.surfaces = ["terminal"];
  const ui = await openEvidence($, INLINE_80);
  await ui.press({ key: "f" });
  await ui.input({ key: "search", text: "a1B2c3D4", kind: "change" });
  expect(await entryRows(ui)).toEqual([]);
  await ui.unmount();
});

test("the history follows the ledger, and a ledger of final verifications alone draws none", async ($, on) => {
  const w = world(on, FILES);
  const ui = await openEvidence($, DOCK_120);
  const checks = async () => (await body(ui, DOCK_120)).filter((row) => / (passing|failing) /.test(row)).map((row) => row.slice(0, 8).trimEnd());
  expect(await checks()).toEqual(["lint", "manual", "test", "build"]);

  write(w, LEDGER, JSON.stringify({ entries: RUNS.slice(0, 2) }));
  await w.clock.advance(2000);
  expect(await checks()).toEqual(["lint", "build"]);

  write(w, LEDGER, JSON.stringify({ entries: RUNS.slice(-1) }));
  await w.clock.advance(2000);
  expect((await body(ui, DOCK_120))[0]).toStartWith("Today ─");
  await ui.unmount();
});

test("the one row of checks is cut with a mark on a narrow pane", async ($, on) => {
  world(on, FILES);
  const size: Size = { columns: 40, rows: 40, placement: "inline" };
  const ui = await openEvidence($, size);
  expect((await tabBody(ui))[0]).toBe("✗ lint  ✓ manual  ✓ test  ✓ bui…");
  await ui.unmount();
});

test("a registry and a bound plan on disk change nothing: the tab reads neither", async ($, on) => {
  const registry = `${ROOT}/.omca/state/boulder.json`;
  const plan = `${ROOT}/plans/sample.md`;
  const bound = JSON.stringify({ plans: { sample: { active_plan: plan } }, bindings: { s1: { plan_name: "sample" } } });
  const w = world(on, { ...FILES, [registry]: bound, [plan]: "- [~] 1. Blocked\n" });
  const ui = await openEvidence($, DOCK_120);
  expect((await body(ui, DOCK_120))[0]).toBe(checkRow("lint    ▂    ✗ failing   just lint", ago(1, 9, 30), 50));
  expect(w.reads.filter((path) => path === registry || path === plan)).toEqual([]);
  await ui.unmount();
});

test("loading, an empty ledger, and an unreadable ledger each say so", async ($, on) => {
  const atoms = resettableState(on);
  const w = world(on, {});
  const ui = await openEvidence($, DOCK_120);
  expect(await body(ui, DOCK_120)).toEqual(NO_CHECKS);

  atoms.reset("ledger");
  await ui.redraw();
  expect(await body(ui, DOCK_120)).toEqual(["Reading the evidence ledger…"]);

  write(w, LEDGER, '{"entries": [');
  await w.clock.advance(2000);
  await ui.redraw();
  const [error, ...why] = await body(ui, DOCK_120);
  expect(error).toMatch(/^✗ Could not read \.omca\/evidence\/verification-evidence\.json: \S/);
  expect((await ui.find({ type: "Text", text: /^✗ Could not read/ }))?.props).toEqual({ color: "error", wrap: "wrap" });
  expect(why).toEqual(["No verdict can be read from it until it reads again, and OMCA writes only to a ledger that parses."]);

  write(w, LEDGER, '{"items": []}');
  await w.clock.advance(2000);
  await ui.redraw();
  expect((await body(ui, DOCK_120))[0]).toBe("✗ Could not read .omca/evidence/verification-evidence.json: it holds no entries list");
  await ui.unmount();
});

const entryRows = async (ui: Mounted) => (await paneRows(ui)).filter((row) => /^[✓✗] {2}\d\d:\d\d /.test(row));
// The count at the right edge of the key row, which the pane pads with one row below.
const position = async (ui: Mounted) => (await paneRows(ui)).at(-2)?.replace(/^.*(Rerun|Find)\s+/, "");

test("t steps through the types the ledger holds and back to all, x keeps failures, and an empty match names the filter", async ($, on) => {
  world(on, FILES);
  const ui = await openEvidence($, DOCK_190);
  const dim = async (key: string) => (await ui.find({ key }))?.props["dimColor"] === true;
  const types = async () => (await entryRows(ui)).map((row) => row.slice(10, 16));
  const filters = async () => lines(await ui.find({ key: "filter-row" })).join("").trim();

  expect(await Promise.all(["t", "x", "f"].map(dim))).toEqual([true, false, false]);
  expect(await ui.find({ key: "filter-row" })).toBeUndefined();
  for (const key of ["b", "l", "m", "v"]) expect(await ui.find({ key })).toBeUndefined();
  await ui.press({ key: "t" });
  expect(await types()).toEqual(["build "]);
  expect(await position(ui)).toBe("1 of 1");
  expect(await filters()).toBe("BUILD  1 of 6");
  expect(await ui.find({ key: "t" })).toMatchObject({ props: { label: "Build" } });
  expect(await dim("t")).toBe(false);

  await ui.press({ key: "t" });
  expect(await types()).toEqual(["test  ", "test  "]);
  expect(await position(ui)).toBe("1 of 2");
  expect(await filters()).toBe("TEST  2 of 6");

  await ui.press({ key: "x" });
  expect((await entryRows(ui)).map((row) => row.slice(0, 24))).toEqual(["✗  10:00  test    just t"]);
  expect((await ui.find({ key: "x" }))?.props["label"]).toBe("All runs");
  expect(await position(ui)).toBe("1 of 1");
  expect(await filters()).toBe("TEST   FAILING  1 of 6");

  await ui.press({ key: "t" });
  expect((await entryRows(ui)).map((row) => row.slice(0, 24))).toEqual(["✗  09:30  lint    just l"]);
  expect(await filters()).toBe("LINT   FAILING  1 of 6");

  await ui.press({ key: "t" });
  expect(await entryRows(ui)).toEqual([]);
  expect((await ui.find({ type: "Text", text: /^No run matches/ }))?.props).toEqual({ dimColor: true, wrap: "wrap" });
  expect(await paneRows(ui)).toContain("No run matches the filter. Press t or x to change it.");
  expect((await paneRows(ui)).at(-2)).toEndWith("nothing matches");
  expect(await ui.find({ key: "c" })).toBeUndefined();
  expect(await ui.find({ key: "r" })).toBeUndefined();

  await ui.press({ key: "x" });
  expect(await types()).toEqual(["manual"]);
  await ui.press({ key: "t" });
  expect(await types()).toEqual(["final "]);
  await ui.press({ key: "t" });
  expect(await entryRows(ui)).toHaveLength(6);
  expect(await dim("t")).toBe(true);
  await ui.unmount();
});

test("the arrows move the focus one entry, a page key a window, Home and End to the ends, and the engine is left alone", async ($, on) => {
  const handed: number[] = [];
  on("ui.scroll", (_$, e) => (handed.push(e.by), {}));
  const entries = Array.from({ length: 600 }, (_, n) =>
    evidence(n % 7 === 0 ? "lint" : "test", `just test shard-${n}`, n % 5 === 0 ? 1 : 0, new Date(2026, 9, 2, 0, 0, n).toISOString(), "executor", `shard ${n}`),
  );
  world(on, { [LEDGER]: JSON.stringify({ entries }) });
  const ui = await openEvidence($, DOCK_190);
  const scroll = (by: number) => $.ui.scroll({ ...SCROLL, by, bodyRows: 46, contentRows: 47 });
  const focusedRow = async () => (await selectedRow(ui)).slice(18, 40).trimEnd();

  expect(await body(ui, DOCK_190)).toHaveLength(44);
  expect(await entryRows(ui)).toHaveLength(35);
  expect(await focusedRow()).toBe("just test shard-599");
  expect(await position(ui)).toBe("1 of 600");

  await scroll(1);
  expect(await focusedRow()).toBe("just test shard-598");
  await scroll(46);
  expect(await focusedRow()).toBe("just test shard-563");
  expect(await position(ui)).toBe("37 of 600");
  await scroll(-1);
  expect(await focusedRow()).toBe("just test shard-564");
  await scroll(47);
  expect(await focusedRow()).toBe("just test shard-0");
  expect(await position(ui)).toBe("600 of 600");
  expect((await entryRows(ui)).at(-1)).toStartWith("✗  00:00  lint    just test shard-0");
  await scroll(1);
  expect(await focusedRow()).toBe("just test shard-0");
  await scroll(-47);
  expect(await focusedRow()).toBe("just test shard-599");
  expect(handed).toEqual([]);
  await ui.unmount();
});

test("a 1,000-entry ledger draws only the window around the focus, and Down, Page Down, End and Home move it", async ($, on) => {
  const entries = Array.from({ length: 1000 }, (_, n) =>
    evidence("test", `just test shard-${n}`, 0, new Date(2026, 8, 1 + Math.floor(n / 100), 0, 0, n % 100).toISOString(), "executor", `shard ${n}`),
  );
  world(on, { [LEDGER]: JSON.stringify({ entries }) });
  const ui = await openEvidence($, DOCK_190);
  const scroll = (by: number) => $.ui.scroll({ ...SCROLL, by, bodyRows: 46, contentRows: 47 });
  const drawnIndices = async () => {
    const tree = await ui.drawn();
    return entries.flatMap((_, n) => (nodeByKey(tree, `entry-${n}`) === undefined ? [] : [n]));
  };
  const focusedRow = async () => (await selectedRow(ui)).slice(18, 40).trimEnd();
  const span = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, n) => from + n);

  expect(await drawnIndices()).toEqual(span(964, 999));
  expect(await focusedRow()).toBe("just test shard-999");
  expect(await position(ui)).toBe("1 of 1000");

  await scroll(1);
  expect(await focusedRow()).toBe("just test shard-998");
  expect(await drawnIndices()).toEqual(span(964, 999));

  await scroll(46);
  expect(await focusedRow()).toBe("just test shard-962");
  expect(await position(ui)).toBe("38 of 1000");
  expect(await drawnIndices()).toEqual(span(962, 996));

  await scroll(1000);
  expect(await focusedRow()).toBe("just test shard-0");
  expect(await position(ui)).toBe("1000 of 1000");
  expect(await drawnIndices()).toEqual(span(0, 35));

  await scroll(-1000);
  expect(await focusedRow()).toBe("just test shard-999");
  expect(await drawnIndices()).toEqual(span(964, 999));
  await ui.unmount();
});

test("c copies the focused command as drawn, masks and all, and r fills a rerun request without sending it", async ($, on) => {
  const copies: [string, unknown][] = [];
  const fills: string[] = [];
  on("ui.copy", (_$, e) => (copies.push([e.text, e.surface]), { value: { isCopied: true } }));
  on("prompt.fill", (_$, e) => (fills.push(e.text), { isFilled: true }));
  on("prompt.submit", () => {
    throw new Error("the Evidence tab must never submit");
  });
  const w = world(on, { [LEDGER]: JSON.stringify({ entries: RUNS.map((entry, index) => (index === 3 ? { ...entry, command: `${entry.command} --home /home/u/project` } : entry)) }) });
  const ui = await openEvidence($, DOCK_120);

  await $.ui.scroll({ ...SCROLL, by: 2, bodyRows: 36, contentRows: 37 });
  await ui.press({ key: "c" });
  expect(copies).toEqual([["curl -H 'Authorization: Bearer ‹masked›' https://ci.example/run && just test --home ~/project", "terminal"]]);
  expect(w.toasts).toEqual(["Copied the command"]);

  await ui.press({ key: "r" });
  expect(fills).toEqual([
    "Run `curl -H 'Authorization: Bearer ‹masked›' https://ci.example/run && just test --home ~/project` again and log the result with evidence_log as test evidence.",
  ]);
  await $.ui.scroll({ ...SCROLL, by: -2, bodyRows: 36, contentRows: 37 });
  expect(await selected(ui)).toEqual(["entry-5"]);
  await ui.press({ key: "r" });
  expect(fills.at(-1)).toBe("Run the final verification again (`just ci`) and log the verdict with evidence_log as final_verification evidence.");
  await ui.unmount();
});

test("a copy the surface refuses says why, on a dock too narrow for more than the keys", async ($, on) => {
  on("ui.copy", () => ({ value: { isCopied: false, reason: "no-clipboard" } }));
  const w = world(on, FILES);
  const ui = await openEvidence($, DOCK_120);
  await ui.press({ key: "c" });
  expect(w.toasts).toEqual(["Could not copy the command: no-clipboard"]);
  await ui.unmount();
});

test("a rerun a hook keeps out of the prompt box goes to a toast with the text to type, hedged since the cause is unknown", async ($, on) => {
  on("prompt.fill", () => ({ isFilled: false }));
  const w = world(on, FILES);
  const ui = await openEvidence($, DOCK_120);

  await ui.press({ key: "r" });
  expect(w.toasts.at(-1)).toBe("If the prompt box is still empty, type: Run the final verification again (`just ci`) and log the verdict with evidence_log as final_verification evidence.");
  await ui.unmount();
});

test("f opens the Find field and moves the focus to it; typing filters, an unmatched query is named, and submitting it empty closes it", async ($, on) => {
  const w = world(on, FILES);
  const ui = await openEvidence($, INLINE_80);
  expect(await ui.find({ key: "search" })).toBeUndefined();

  await ui.press({ key: "f" });
  await w.clock.settle();
  expect((await body(ui, INLINE_80))[1]).toBe("[Find: command, agent or type] 6 of 6");
  expect(focusRequests(w.logs)).toEqual(["search"]);

  await ui.input({ key: "search", text: "JUST TEST", kind: "change" });
  expect((await entryRows(ui)).map((row) => row.slice(10, 16))).toEqual(["test  ", "test  "]);
  expect((await body(ui, INLINE_80))[1]).toBe("[Find: JUST TEST] 2 of 6");
  expect(await position(ui)).toBe("1 of 2");
  expect((await ui.find({ key: "search" }))?.props).toMatchObject({ label: "Find", value: "JUST TEST" });

  await ui.input({ key: "search", text: "explorer" });
  expect((await entryRows(ui)).map((row) => row.slice(10, 16))).toEqual(["lint  "]);

  await ui.input({ key: "search", text: "nowhere", kind: "change" });
  expect(await entryRows(ui)).toEqual([]);
  expect(await paneRows(ui)).toContain('No run matches "nowhere". Press f to change it.');
  expect((await paneRows(ui)).at(-2)).toEndWith("nothing matches");

  await ui.input({ key: "search", text: "" });
  expect(await ui.find({ key: "search" })).toBeUndefined();
  expect(await position(ui)).toBe("1 of 6");
  await ui.unmount();
});

test("OMCA_GLYPHS=ascii draws the Evidence tab from the ASCII set", async ($, on) => {
  world(on, FILES, {}, { OMCA_GLYPHS: "ascii" });
  const ui = await openEvidence($, INLINE_80);
  expect(await body(ui, INLINE_80)).toEqual([
    "x lint  + manual  + test  + build",
    "Today ------------------------------------------------------------------",
    "+  11:45  final   just ci                                 @ orchestrator",
    "    │COMPLETE",
    "    2026-10-02 11:45:00 - @ orchestrator",
    "+  11:00  manual  bun scripts/qa/visual.ts evidence       @ orchestrator",
    "+  10:20  test    curl -H 'Authoriza.../run && just test  @ executor",
    "x  10:00  test    just test-mod                           @ executor",
    "  v 2 more",
    "t: Type  x: Failures only  f: Find  c: Copy  r: Rerun             1 of 6",
    " ",
  ]);
  expect(rowRuns(await ui.drawn(), 3)[4]).toEqual({ text: "test  ", color: "inactive" });
  await $.ui.scroll({ ...SCROLL, by: 2, bodyRows: 10, contentRows: 11 });
  const drawn = (await body(ui, INLINE_80)).map((row) => row.replace(/│/g, ""));
  expect(drawn.filter((row) => !isAscii(row))).toEqual([]);
  expect(await ui.find({ type: "Text", text: /2 secrets masked/ })).toBeDefined();
  await ui.unmount();

  const tall = await openEvidence($, DOCK_120);
  expect((await body(tall, DOCK_120)).slice(0, 3).map((row) => row.slice(0, 24))).toEqual([
    "lint    x    x failing  ",
    "manual  #    + passing  ",
    "test    x #  + passing  ",
  ]);
  await tall.unmount();
});

// The rows under the tab bar and, where the pane draws one, the rule and the blank row below it.
async function tabBody(ui: Mounted): Promise<string[]> {
  const rows = await paneRows(ui);
  return rows.slice(/^[─━]+$/.test(rows[1] ?? "") ? 3 : 1);
}

const SHORT_INLINE: Size = { columns: 80, rows: 24, placement: "inline" };

test("a short pane hands the engine no more than its rows: the checks in one row, the filter state, a timeline row with its cues, then one key row with the count", async ($, on) => {
  world(on, FILES);
  const ui = await openEvidence($, SHORT_INLINE);
  const shown = await tabBody(ui);
  // The last row is the pad that keeps the arrows and the wheel on this tab's own scroll.
  expect(shown).toEqual([
    SUMMARY,
    "Today ──────────────────────────────────────────────────────────────────",
    "✓  11:45  final   just ci                                 ◆ orchestrator",
    "    │COMPLETE",
    "  ↓ 5 more",
    "t: Type  x: Failures only  f: Find  c: Copy  r: Rerun             1 of 6",
    " ",
  ]);

  await ui.press({ key: "x" });
  expect(await tabBody(ui)).toEqual([
    SUMMARY,
    "  FAILING  2 of 6",
    "Today ──────────────────────────────────────────────────────────────────",
    "✗  10:00  test    just test-mod                           ◆ executor",
    "  ↓ 1 more",
    "t: Type  x: All runs  f: Find  c: Copy  r: Rerun                  1 of 2",
    " ",
  ]);

  await ui.press({ key: "f" });
  expect((await tabBody(ui)).slice(0, 3)).toEqual([
    SUMMARY,
    "[Find: command, agent or type]  FAILING  2 of 6",
    "Today ──────────────────────────────────────────────────────────────────",
  ]);
  await ui.unmount();
});

test("below five rows the key row is the first thing to go, and the Find field keeps its place under the checks", async ($, on) => {
  world(on, FILES);
  const base = pane("terminal", SHORT_INLINE);
  await $.command.run(run("", SHORT_INLINE.columns));
  const ui = await $.ui.mount({ ...base, props: { ...base.props, scroll: { offset: 0, bodyRows: 6 } } });
  await ui.press({ key: "3" });
  await ui.press({ key: "f" });
  await ui.redraw();
  const shown = await tabBody(ui);
  expect(shown).toHaveLength(6);
  expect(shown.slice(0, 2)).toEqual([
    SUMMARY,
    "[Find: command, agent or type] 6 of 6",
  ]);
  expect(shown.some((row) => row.startsWith("t: Type"))).toBe(false);
  expect(shown.slice(-2)[0]).toMatch(/^ {2}↓ \d+ more$/);
  await ui.unmount();
});

test("entries out of view are counted in a cue above and one below, and the last entry has none below", async ($, on) => {
  world(on, FILES);
  const ui = await openEvidence($, INLINE_80);
  const cues = async () => (await tabBody(ui)).filter((row) => /^ {2}[↑↓] \d+ more$/.test(row));
  expect(await cues()).toEqual(["  ↓ 2 more"]);
  await $.ui.scroll({ ...SCROLL, by: 2, bodyRows: 10, contentRows: 11 });
  expect(await cues()).toEqual(["  ↑ 1 more", "  ↓ 3 more"]);
  await $.ui.scroll({ ...SCROLL, by: 11, bodyRows: 10, contentRows: 11 });
  expect((await tabBody(ui)).at(-2)).toEndWith(" 6 of 6");
  expect((await cues()).map((cue) => cue.trim().slice(0, 1))).toEqual(["↑"]);
  await ui.unmount();
});

test("the opened entry takes every row left after its neighbours below, and shows its long output in a region", async ($, on) => {
  const entries = Array.from({ length: 6 }, (_, n) => evidence("test", `just test shard-${n}`, 0, local(2, 9, n), "executor", TALL_OUTPUT));
  world(on, { [LEDGER]: JSON.stringify({ entries }) });
  const ui = await openEvidence($, DOCK_120);
  const shown = await tabBody(ui);
  const at = shown.findIndex((row) => row.startsWith("✓  09:05"));
  const keys = shown.findIndex((row) => row.startsWith("t: Type"));
  expect(shown.slice(at + 1, at + 3)).toEqual(["    │output line 1", "    │output line 2"]);
  expect(shown.slice(keys - 5, keys).map((row) => row.slice(0, 26))).toEqual(["    2026-10-02 09:05:00 · ", "✓  09:04  test    just tes", "✓  09:03  test    just tes", "✓  09:02  test    just tes", "  ↓ 2 more"]);
  expect(Number(nodeByKey(await ui.drawn(), OPENED_REGION)?.props?.["height"])).toBe(keys - 5 - (at + 1));
  await ui.unmount();
});

test("in the stacked layout the wheel over the opened entry scrolls its output and over the list moves the focus", async ($, on) => {
  const entries = Array.from({ length: 6 }, (_, n) => evidence("test", `just test shard-${n}`, 0, local(2, 9, n), "executor", TALL_OUTPUT));
  world(on, { [LEDGER]: JSON.stringify({ entries }) });
  const ui = await openEvidence($, DOCK_190);
  const at = (await tabBody(ui)).findIndex((row) => row.startsWith("✓  09:05"));
  const chrome = CHROME[DOCK_190.columns] ?? 0;
  const status = async () => (await body(ui, DOCK_190)).at(-2);
  const wheel = (by: number, row: number) => $.ui.scroll({ ...SCROLL, by, bodyRows: 46, contentRows: 47, pointer: { column: 8, row: chrome + row } });
  const offsetOf = async () => Number(/^↑ (\d+) more$/.exec(lines(nodeByKey(await ui.drawn(), OPENED_REGION)).at(0)?.trim() ?? "")?.[1] ?? 0);

  await wheel(3, at + 3);
  expect(await offsetOf()).toBe(3);
  expect(await status()).toEndWith(" 1 of 6");
  await wheel(1, at + 1 + (await tabBody(ui)).slice(at + 1).findIndex((row) => /^✓ {2}\d\d:\d\d/.test(row)));
  expect(await status()).toEndWith(" 2 of 6");
  expect(await offsetOf()).toBe(0);
  await ui.unmount();
});

test("a ledger with no entries says what the tab keeps and how the first check gets in it, beside a mascot", async ($, on) => {
  world(on, { [LEDGER]: JSON.stringify({ entries: [] }) });
  const ui = await openEvidence($, DOCK_120);
  expect(await body(ui, DOCK_120)).toEqual(NO_CHECKS);
  expect(childrenOf((childrenOf(nodeByKey(await ui.drawn(), "empty") ?? { type: "Box" })[0] ?? { type: "Box" }) as Node).map((child) => (child as Node).type)).toEqual(["Image"]);
  await ui.unmount();
});

test("Evidence rows stay inside the body less the gutter at every size, docked and inline, on both surfaces", async ($, on) => {
  const long = evidence("manual", `bun scripts/qa/visual.ts ${"evidence ".repeat(30)}`, 127, local(2, 12, 0), "oh-my-claudeagent:viewer", "x".repeat(400));
  world(on, { [LEDGER]: JSON.stringify({ entries: [...RUNS, long] }) });
  await $.command.run(run(""));
  for (const size of [...SIZES, DOCK_210, { columns: 40, rows: 40, placement: "inline" } as const]) {
    for (const surface of SURFACES) {
      const room = usableColumns(bodyColumns(size));
      const ui = await $.ui.mount(pane(surface, size));
      await ui.press({ key: "3" });
      for (const searching of [false, true]) {
        if (searching) await ui.press({ key: "f" });
        // The first row is the pane's tab bar.
        for (const child of topRows(await ui.drawn()).slice(1)) {
          expect(cellsAcross(child), `${size.columns} ${size.placement} ${surface}`).toBeLessThanOrEqual(room);
        }
      }
      await ui.unmount();
    }
  }
});

test("by default the checks and rows draw Nerd Font outcome glyphs and each agent's icon, a space or a gap after each", async ($, on) => {
  world(on, FILES, {}, { OMCA_GLYPHS: "" });
  const ui = await openEvidence($, INLINE_80);
  expect((await body(ui, INLINE_80)).slice(0, 3)).toEqual([
    "\u{f057} lint  \u{f058} manual  \u{f058} test  \u{f058} build",
    "Today ──────────────────────────────────────────────────────────────────",
    "\u{f058}  11:45  final   just ci                                 \u{f001} orchestrator",
  ]);
  const drawn = (await body(ui, INLINE_80)).join("\n");
  expect([...drawn.matchAll(/[\u{e000}-\u{f8ff}](?=\S)/gu)].map((match) => match[0])).toEqual([]);
  await ui.unmount();

  const tall = await openEvidence($, DOCK_120);
  const history = (await body(tall, DOCK_120)).slice(0, 4).join("\n");
  expect(history).toContain("\u{f057} failing");
  expect([...history.matchAll(/[\u{e000}-\u{f8ff}](?=\S)/gu)].map((match) => match[0])).toEqual([]);
  await tall.unmount();
});
