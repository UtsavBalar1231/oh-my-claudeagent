import type { On, RenderElement, RenderSurface } from "claude-code";
import { type Engine, expect } from "claude-code/testing";
import type { MetricsRecord } from "../../src/core/metrics.ts";
import { RENAMES } from "../../src/core/agent-names.ts";
import { usableColumns } from "../../src/core/ui-kit.ts";
import { test } from "./kit.ts";
import {
  bodyColumns,
  cellsAcross,
  childrenOf,
  isAscii,
  isNode,
  nodeByKey,
  pane,
  resettableState,
  ROOT,
  run,
  type Size,
  SIZES,
  textOf,
  topRows,
  world,
  write,
} from "./world.ts";

const METRICS = `${ROOT}/.omca/metrics`;
const DOCK_200: Size = { columns: 200, rows: 50, placement: "dock" };
// The terminal keeps a gutter column that a remote surface does not.
const WIDTH = usableColumns(bodyColumns(DOCK_200)) - 1;
const SURFACES = ["terminal", "desktop"] as const;

const record = (sessionId: string, agentId: string, fields: Partial<MetricsRecord>): string =>
  JSON.stringify({
    session_id: sessionId,
    agent_id: agentId,
    agent_type: "oh-my-claudeagent:executor",
    model: "claude-sonnet-5-5",
    effort: "high",
    started_at: "2026-10-01T09:00:00.000Z",
    ended_at: "2026-10-01T09:02:00.000Z",
    duration_ms: 120_000,
    input_tokens: 40_000,
    output_tokens: 6_000,
    estimated_cost_usd: 0.14,
    outcome: "completed",
    evidence_logged: true,
    ...fields,
  } satisfies MetricsRecord);

const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const EXPLORE = { agent_type: "oh-my-claudeagent:explorer", model: "claude-haiku-4-5", evidence_logged: false } as const;
const ARCHITECT = { agent_type: "oh-my-claudeagent:architect", model: "gateway-reasoner", estimated_cost_usd: null } as const;

const PASSED = { checks_run: 2, checks_failed: 0, last_check_exit: 0, task_id: "1", reopened: false } as const;
const FAILED = { checks_run: 1, checks_failed: 1, last_check_exit: 1, task_id: "2", reopened: false } as const;
const RUNNING = { outcome: "running", ended_at: null, duration_ms: null, estimated_cost_usd: null, evidence_logged: null } as const;

const FIXTURE = {
  [`${METRICS}/${S1}/a-e1.json`]: record(S1, "a-e1", { duration_ms: 60_000, ...PASSED }),
  [`${METRICS}/${S1}/a-e2.json`]: record(S1, "a-e2", { duration_ms: 240_000, input_tokens: 900_000, output_tokens: 90_000, estimated_cost_usd: 2.7, ...FAILED }),
  [`${METRICS}/${S1}/a-x1.json`]: record(S1, "a-x1", { ...EXPLORE, duration_ms: 20_000, input_tokens: 8_000, output_tokens: 1_000, estimated_cost_usd: 0.013 }),
  [`${METRICS}/${S1}/a-o1.json`]: record(S1, "a-o1", { ...ARCHITECT, duration_ms: 400_000, input_tokens: 120_000, output_tokens: 9_000 }),
  [`${METRICS}/${S1}/broken.json`]: '{"session_id": "',
  [`${METRICS}/${S2}/a-e3.json`]: record(S2, "a-e3", { outcome: "aborted", duration_ms: 90_000, input_tokens: 5_000, output_tokens: 500, estimated_cost_usd: 0.015, evidence_logged: false }),
  [`${METRICS}/${S2}/a-x2.json`]: record(S2, "a-x2", { ...EXPLORE, outcome: "empty", model: "gateway-small", duration_ms: 10_000, input_tokens: 3_000, output_tokens: 0, estimated_cost_usd: null }),
  [`${METRICS}/${S2}/a-x3.json`]: record(S2, "a-x3", { ...EXPLORE, ...RUNNING, input_tokens: 0, output_tokens: 0 }),
  [`${METRICS}/${S2}/notes.txt`]: "not a record",
};

const FILES = {
  [`${METRICS}/${S1}/a-1.json`]: record(S1, "a-1", { started_at: "2026-10-01T09:00:00.000Z", ...PASSED }),
  [`${METRICS}/${S1}/a-2.json`]: record(S1, "a-2", { started_at: "2026-10-01T09:10:00.000Z", input_tokens: 400_000, output_tokens: 20_000, estimated_cost_usd: 1.2, ...FAILED }),
  [`${METRICS}/${S1}/a-3.json`]: record(S1, "a-3", { ...EXPLORE, started_at: "2026-10-01T09:05:00.000Z", input_tokens: 9_000, output_tokens: 1_000, estimated_cost_usd: 0.014 }),
  [`${METRICS}/${S1}/a-4.json`]: record(S1, "a-4", { ...ARCHITECT, started_at: "2026-10-01T09:20:00.000Z", input_tokens: 200_000, output_tokens: 10_000, outcome: "aborted" }),
};

const typed = (name: string) => ({ agent_type: `oh-my-claudeagent:${name}` });
const recordsOf = (name: string, ...fields: Partial<MetricsRecord>[]) =>
  Object.fromEntries(fields.map((own, n) => [`${METRICS}/${S1}/${name}${n}.json`, record(S1, `${name}${n}`, { ...typed(name), ...own })]));

const GREEN = "green_FOR_SUBAGENTS_ONLY";
const BLUE = "blue_FOR_SUBAGENTS_ONLY";
const PURPLE = "purple_FOR_SUBAGENTS_ONLY";

const piece = (props: Record<string, unknown>, run: string) => ({ type: "Text", ...(Object.keys(props).length === 0 ? {} : { props }), children: [run] });
const line = (...pieces: unknown[]) => ({ type: "Text", props: { wrap: "truncate-end" }, children: pieces });

// The rows of a tree, a column Box and the empty state's two columns spread into the rows they hold.
function spread(element: unknown): string[] {
  if (!isNode(element)) return [textOf(element)];
  if (element.type === "Box" && element.props?.["key"] === "empty") return spread(childrenOf(element)[1]);
  if (element.type === "Box" && element.props?.["flexDirection"] === "column") return childrenOf(element).flatMap(spread);
  return [textOf(element)];
}

/** The tab's own rows: what follows the tab bar and, where one is drawn, the rule under it and its blank row. */
function page(tree: RenderElement): string[] {
  const all = topRows(tree).flatMap(spread);
  return all.slice(/^[─-]/.test(all[1] ?? "") ? 3 : 1);
}

/** The page without the blank rows that hold the keys down on the pane's last row. */
function screen(tree: RenderElement): string[] {
  const drawn = page(tree);
  const keys = drawn.findLastIndex((row) => row.startsWith("r: "));
  if (keys !== drawn.length - 1) return drawn;
  const content = drawn.slice(0, keys);
  while (content.at(-1) === " ") content.pop();
  return [...content, drawn[keys] ?? ""];
}

const keysRow = (width: number, status: string) => `r: Reload${" ".repeat(width - "r: Reload".length - status.length)}${status}`;
const section = (width: number, most: string) => `Tokens per run ${"─".repeat(width - "Tokens per run ".length - ` most ${most} ─`.length)} most ${most} ─`;

const agentLines = (tree: RenderElement) => page(tree).filter((row) => /^[^ !] [a-z]/.test(row));
const adviceLines = (tree: RenderElement) => page(tree).filter((row) => row.startsWith("! "));

async function statsTab($: Engine, size: Size = DOCK_200, surface: RenderSurface = "terminal"): Promise<RenderElement> {
  await $.command.run(run("stats", size.columns));
  const ui = await $.ui.mount(pane(surface, size));
  const tree = await ui.drawn();
  await ui.unmount();
  return tree;
}

async function narrowed($: Engine, columns: number): Promise<RenderElement> {
  await $.command.run(run("stats"));
  const mount = pane("terminal", DOCK_200);
  const ui = await $.ui.mount({ ...mount, props: { ...mount.props, bodyColumns: columns } });
  const tree = await ui.drawn();
  await ui.unmount();
  return tree;
}

const spoken = (on: On) => on("session.info", () => ({ value: { isScreenReader: true } as never }));

const ADVICE = [
  "! executor ended 1 of 2 checked runs on a failing check, or was sent back",
  "! executor finished 1 of 3 runs without logging a check",
  "! executor was stopped in 1 of 3 runs",
];

test("the Stats page leads with the total and ranks one bar an agent by cost, then says what to change and charts each run, on the terminal and the desktop", async ($, on) => {
  world(on, FIXTURE);
  expect(await $.command.run(run("stats", 200))).toEqual({});

  for (const surface of SURFACES) {
    const width = surface === "terminal" ? WIDTH : WIDTH + 1;
    const room = width - 37;
    const top = ["$2.87+  7 agent runs in 2 sessions · 1 running · 1 record unreadable", " "];
    const body = [
      `◆ executor   ${"▆".repeat(room)}   $2.86  3 runs   1m30s`,
      " ",
      `◆ explorer   ▆${" ".repeat(room - 1)}  $0.01+  3 runs     15s`,
      " ",
      `◆ architect  ${" ".repeat(room)} no cost   1 run   6m40s`,
      " ",
      ...ADVICE,
      " ",
      section(width, "990k"),
      "  █        ",
      "  █        ",
      "  █        ",
      "  █        ",
      "▂ █ ▁ ▅ ▁ ▁",
    ];
    const status = "Claude Code's estimate · + leaves out runs without a price";

    const ui = await $.ui.mount(pane(surface, DOCK_200));
    const tree = await ui.drawn();
    expect(screen(tree), surface).toEqual(surface === "terminal" ? [...top, ...body, keysRow(width, status)] : [...top, `r: Reload  ${status}`, ...body]);
    expect((await ui.findAll({ type: "Button" })).map((button) => button.props["hotkey"])).toEqual(["1", "2", "3", "4", "5", "6", "r"]);
    await ui.unmount();
  }
});

test("an agent's row is its glyph and bar in its roster color, its name, its cost in bold, then its runs and usual time muted", async ($, on) => {
  world(on, FILES);
  const tree = await statsTab($);
  const body = nodeByKey(tree, "stats-body");
  const units = childrenOf((childrenOf((childrenOf(body ?? { type: "" })[0] ?? { type: "" }) as never)[0] ?? { type: "" }) as never);
  const room = WIDTH - 37;
  const muted = { color: "inactive" };
  const bold = { weight: "semibold" };

  expect(units.slice(0, 5)).toEqual([
    line(piece({ color: GREEN }, "◆ "), piece({}, "executor   "), piece({ color: GREEN }, "▆".repeat(room)), piece({}, ""), piece(bold, "   $1.34"), piece(muted, "  2 runs"), piece(muted, "   2m00s")),
    piece({}, " "),
    line(piece({ color: BLUE }, "◆ "), piece({}, "explorer   "), piece({ color: BLUE }, "▆"), piece({}, " ".repeat(room - 1)), piece(bold, "   $0.01"), piece(muted, "   1 run"), piece(muted, "   2m00s")),
    piece({}, " "),
    line(piece({ color: PURPLE }, "◆ "), piece({}, "architect  "), piece({ color: PURPLE }, ""), piece({}, " ".repeat(room)), piece(bold, " no cost"), piece(muted, "   1 run"), piece(muted, "   2m00s")),
  ]);
});

test("with nothing priced the total and the bars measure tokens, the most first, and no note about prices is drawn", async ($, on) => {
  world(on, {
    ...recordsOf("executor", { estimated_cost_usd: null }),
    ...recordsOf("architect", { estimated_cost_usd: null, input_tokens: 83_000, output_tokens: 9_000 }),
  });
  const tree = await statsTab($);
  const room = WIDTH - 37;

  expect(page(tree)[0]).toBe("138k tokens  2 agent runs in 1 session");
  expect(agentLines(tree)).toEqual([
    `◆ architect  ${"▆".repeat(room)}   92.0k   1 run   2m00s`,
    `◆ executor   ${"▆".repeat(Math.round(room / 2))}${" ".repeat(room - Math.round(room / 2))}   46.0k   1 run   2m00s`,
  ]);
  expect(page(tree).at(-1)).toBe("r: Reload");
});

test("with every run priced the total and each cost carry no plus, and the note names the estimate alone", async ($, on) => {
  world(on, recordsOf("executor", {}, {}));
  const tree = await statsTab($);

  expect(page(tree)[0]).toBe("$0.28  2 agent runs in 1 session");
  expect(agentLines(tree)[0]).toEndWith("   $0.28  2 runs   2m00s");
  expect(page(tree).at(-1)).toBe(keysRow(WIDTH, "Claude Code's estimate"));
});

test("an agent still running has no usual time, no advice and no column in the chart", async ($, on) => {
  world(on, { ...recordsOf("executor", {}, {}), ...recordsOf("viewer", RUNNING) });
  const tree = await statsTab($);

  expect(agentLines(tree)[1]).toBe(`◆ viewer    ${" ".repeat(WIDTH - 36)} no cost   1 run running`);
  expect(page(tree)[0]).toBe("$0.28  3 agent runs in 1 session · 1 running");
  expect(adviceLines(tree)).toEqual([]);
  expect(page(tree).filter((row) => row.startsWith("█"))).toEqual(Array.from({ length: 5 }, () => "█ █"));
});

test("as the pane narrows the usual time and the run count give way, then the run count, so the bar keeps eight cells", async ($, on) => {
  world(on, FILES);
  const executor = async (width: number) => agentLines(await narrowed($, width + 4))[0];
  const row = (bar: number, rest: string) => `◆ executor   ${"▆".repeat(bar)}   $1.34${rest}`;

  expect(await executor(45)).toBe(row(8, "  2 runs   2m00s"));
  expect(await executor(44)).toBe(row(15, "  2 runs"));
  expect(await executor(37)).toBe(row(8, "  2 runs"));
  expect(await executor(36)).toBe(row(15, ""));
});

test("a name longer than sixteen cells is cut, and the other names pad to it", async ($, on) => {
  world(on, { ...recordsOf("claude-code-guide-extended-edition", { estimated_cost_usd: 2 }), ...recordsOf("executor", { estimated_cost_usd: 1 }) });
  const lines = agentLines(await statsTab($));

  expect(lines.map((row) => row.slice(0, 20))).toEqual(["◆ claude-code-gui…  ", `${"◆ executor".padEnd(20)}`]);
  expect(lines[0]).toEndWith("▆   $2.00   1 run   2m00s");
});

test("advice lists what touched the most runs first and stops at three lines", async ($, on) => {
  const unlogged = { evidence_logged: false };
  world(on, {
    ...recordsOf("executor", unlogged, {}, {}, {}),
    ...recordsOf("viewer", { outcome: "empty" }, { outcome: "empty" }, { outcome: "empty" }),
    ...recordsOf("explorer", { outcome: "aborted" }, { outcome: "aborted" }),
    ...recordsOf("build-fixer", FAILED),
  });

  expect(adviceLines(await statsTab($))).toEqual([
    "! viewer came back with nothing in 3 of 3 runs",
    "! explorer was stopped in 2 of 2 runs",
    "! executor finished 1 of 4 runs without logging a check",
  ]);
});

test("a checked run slipped when its last check did not pass or its task was reopened; a run with no check, or still running, does not count", async ($, on) => {
  world(on, {
    ...recordsOf("executor", PASSED, PASSED, PASSED, { ...PASSED, reopened: true }, {}),
    ...recordsOf("build-fixer", FAILED, { ...PASSED, last_check_exit: null }),
    ...recordsOf("architect", {}, { ...PASSED, ...RUNNING }),
    ...recordsOf("explorer", PASSED),
  });

  expect(adviceLines(await statsTab($))).toEqual([
    "! build-fixer ended 2 of 2 checked runs on a failing check, or was sent back",
    "! executor ended 1 of 4 checked runs on a failing check, or was sent back",
  ]);
});

test("only the roles that run checks are told they finished without logging one", async ($, on) => {
  const roles = ["executor", "build-fixer", "explorer", "researcher", "viewer", "analyzer", "architect", "planner", "reviewer", "custom-agent"];
  world(on, Object.assign({}, ...roles.map((name) => recordsOf(name, { evidence_logged: false }))));

  expect(adviceLines(await statsTab($))).toEqual([
    "! build-fixer finished 1 of 1 run without logging a check",
    "! executor finished 1 of 1 run without logging a check",
  ]);
});

test("the chart is one column a finished run, oldest first, in its agent's color, under the most tokens any of them took", async ($, on) => {
  world(on, { ...FILES, ...recordsOf("viewer", RUNNING) });
  const tree = await statsTab($);

  expect(page(tree).slice(page(tree).indexOf(section(WIDTH, "420k")) + 1, -1).filter((row) => row !== " ")).toEqual(["    █  ", "    █  ", "    █ ▄", "    █ █", "▄ ▁ █ █"]);
  const body = nodeByKey(tree, "stats-body");
  const units = childrenOf((childrenOf((childrenOf(body ?? { type: "" })[0] ?? { type: "" }) as never)[0] ?? { type: "" }) as never);
  const bottom = units.at(-1);
  const drawn = childrenOf(isNode(bottom) ? bottom : { type: "" }).map((part) => (isNode(part) ? [part.props?.["color"], textOf(part)] : []));
  expect(drawn.filter(([, cell]) => cell !== " ")).toEqual([
    [GREEN, "▄"],
    [BLUE, "▁"],
    [GREEN, "█"],
    [PURPLE, "█"],
  ]);
});

test("a chart with more runs than the pane has columns shows the newest, and names the most among those it draws", async ($, on) => {
  const at = (n: number) => `2026-10-01T09:${String(n).padStart(2, "0")}:00.000Z`;
  const many = Array.from({ length: 60 }, (_, n) => ({ started_at: at(n), ...(n === 0 ? { input_tokens: 990_000 } : {}) }));
  world(on, recordsOf("executor", ...many));
  const drawn = page(await statsTab($));
  const head = drawn.indexOf(section(WIDTH, "46.0k"));

  expect(head).toBeGreaterThan(0);
  expect(drawn[head + 1]).toBe(Array.from({ length: Math.floor((WIDTH + 1) / 2) }, () => "█").join(" "));
});

test("one finished run draws no chart", async ($, on) => {
  world(on, recordsOf("executor", {}));

  expect(screen(await statsTab($))).toEqual(["$0.14  1 agent run in 1 session", " ", `◆ executor  ${"▆".repeat(WIDTH - 36)}   $0.14   1 run   2m00s`, keysRow(WIDTH, "Claude Code's estimate")]);
});

test("spare rows set the agents apart before they raise the chart, and without them the agents sit together", async ($, on) => {
  world(on, FIXTURE);
  const shape = async (rows: number) => {
    const drawn = screen(await statsTab($, { columns: 200, rows, placement: "dock" }));
    const first = drawn.findIndex((row) => row.startsWith("◆ executor"));
    const head = drawn.findIndex((row) => row.startsWith("Tokens per run"));
    return { isApart: drawn[first + 1] === " ", chart: drawn.length - 1 - head - 1 };
  };

  expect(await shape(19)).toEqual({ isApart: false, chart: 2 });
  expect(await shape(20)).toEqual({ isApart: false, chart: 3 });
  expect(await shape(22)).toEqual({ isApart: true, chart: 3 });
  expect(await shape(40)).toEqual({ isApart: true, chart: 5 });
});

test("a short pane keeps the total and the keys in view and scrolls what is between", async ($, on) => {
  world(on, FIXTURE);
  on("ui.scroll", () => ({}));
  const size: Size = { columns: 200, rows: 14, placement: "dock" };
  await $.command.run(run("stats", size.columns));
  const ui = await $.ui.mount(pane("terminal", size));
  const scroll = (by: number) => $.ui.scroll({ component: "Pane", requestId: "omca", offset: 0, by, bodyRows: 10, contentRows: 11, origin: { kind: "person" } });
  const shown = async () => {
    const drawn = page(await ui.drawn());
    return [drawn.slice(0, 1), drawn.slice(1, -2).map((row) => row.replace(/ *▆.*$| {2}.*$/, "").trimEnd()), drawn.at(-2)];
  };
  const total = ["$2.87+  7 agent runs in 2 sessions · 1 running · 1 record unreadable"];
  const keys = keysRow(WIDTH, "Claude Code's estimate · + leaves out runs without a price");

  // The row past the keys is what lets the engine raise a scroll for the region.
  expect(page(await ui.drawn())).toHaveLength(10);
  expect(page(await ui.drawn()).at(-1)).toBe(" ");
  expect(await shown()).toEqual([total, ["◆ executor", "◆ explorer", "◆ architect", "", ADVICE[0], ADVICE[1], "↓ more · wheel to scroll"], keys]);
  await scroll(1);
  expect(await shown()).toEqual([total, ["↑ 1 more", "◆ explorer", "◆ architect", "", ADVICE[0], ADVICE[1], "↓ more · wheel to scroll"], keys]);
  await scroll(11);
  expect((await shown())[1]?.slice(0, 1)).toEqual(["↑ 5 more"]);
  expect(page(await ui.drawn()).at(-3)).toBe("▁ █ ▁ ▂ ▁ ▁");
  expect((await shown())[2]).toBe(keys);
  await scroll(-11);
  expect((await shown())[1]?.[0]).toBe("◆ executor");
  await ui.unmount();
});

test("a remote surface draws the whole page with its keys under the total, however short the pane", async ($, on) => {
  world(on, FIXTURE);
  const short = page(await statsTab($, { columns: 200, rows: 14, placement: "dock" }, "desktop"));

  expect(short[1]).toStartWith("r: Reload  Claude Code's estimate");
  expect(short.filter((row) => row.includes("more ·"))).toEqual([]);
  expect(short.slice(2).filter((row) => row.startsWith("◆ "))).toHaveLength(3);
  expect(short.at(-1)).toBe("▁ █ ▁ ▂ ▁ ▁");
});

test("a screen reader hears each agent's figures with no bar, and no chart", async ($, on) => {
  spoken(on);
  world(on, FIXTURE);

  expect(screen(await statsTab($))).toEqual([
    "$2.87+  7 agent runs in 2 sessions · 1 running · 1 record unreadable",
    " ",
    "◆ executor      $2.86  3 runs   1m30s",
    " ",
    "◆ explorer     $0.01+  3 runs     15s",
    " ",
    "◆ architect   no cost   1 run   6m40s",
    " ",
    ...ADVICE,
    keysRow(WIDTH, "Claude Code's estimate · + leaves out runs without a price"),
  ]);
});

test("Stats rows stay inside the body at every size, docked and inline, on both surfaces", async ($, on) => {
  world(on, { ...FIXTURE, ...recordsOf("claude-code-guide-extended-edition", {}) });
  await $.command.run(run("stats"));

  for (const size of SIZES) {
    for (const surface of SURFACES) {
      const room = usableColumns(bodyColumns(size));
      const ui = await $.ui.mount(pane(surface, size));
      const drawn = await ui.drawn();
      expect(page(drawn).some((row) => row.startsWith("$3.01+"))).toBe(true);
      for (const child of topRows(drawn).slice(1)) {
        expect(cellsAcross(child), `${size.columns} ${size.placement} ${surface}`).toBeLessThanOrEqual(room);
      }
      await ui.unmount();
    }
  }
});

test("until the records are read the page says it is reading, with no key", async ($, on) => {
  const atoms = resettableState(on);
  world(on, FILES);
  await $.command.run(run("stats"));
  const ui = await $.ui.mount(pane("terminal", DOCK_200));

  atoms.reset("stats");
  await ui.redraw();
  expect(page(await ui.drawn())).toEqual(["Reading the agent records…"]);
  expect((await ui.findAll({ type: "Button" })).map((button) => button.props["hotkey"])).toEqual(["1", "2", "3", "4", "5", "6"]);
  await ui.unmount();
});

const EMPTY = ["No runs yet", "Once agents have worked here, this shows what each one costs, how long it takes and whether its work held up."];

test("/omca stats reads the records afresh each time, r reloads a drawn page, and a failed read shows its reason", async ($, on) => {
  const w = world(on);
  await $.command.run(run("stats"));
  const ui = await $.ui.mount(pane("terminal", DOCK_200));
  const drawn = async () => screen(await ui.drawn());

  expect(await drawn()).toEqual(EMPTY);

  write(w, `${METRICS}/${S1}/broken.json`, "{");
  await $.command.run(run("stats"));
  expect(await drawn()).toEqual([...EMPTY, "1 record unreadable"]);

  write(w, `${METRICS}/${S1}/a-e1.json`, record(S1, "a-e1", {}));
  write(w, `${METRICS}/${S1}/worse.json`, "[]");
  await $.command.run(run("stats"));
  expect((await drawn())[0]).toBe("$0.14  1 agent run in 1 session · 2 records unreadable");

  write(w, `${METRICS}/${S1}/a-e2.json`, record(S1, "a-e2", {}));
  await ui.press({ key: "r" });
  expect((await drawn())[0]).toBe("$0.28  2 agent runs in 1 session · 2 records unreadable");

  w.files.clear();
  write(w, METRICS, "a file where the directory belongs");
  await ui.press({ key: "r" });
  expect(await drawn()).toEqual([`✗ Could not read .omca/metrics: ENOENT: no such directory, ${METRICS}`, "r: Reload"]);
  await ui.unmount();
});

test("the empty state draws a sleeping mascot beside its words, and words alone where there is no room for it", async ($, on) => {
  world(on);
  const wide = await statsTab($);
  expect(nodeByKey(wide, "mascot-empty")?.type).toBe("Image");

  const narrow = await narrowed($, 34);
  expect(nodeByKey(narrow, "mascot-empty")).toBeUndefined();
  expect(page(narrow)).toEqual(EMPTY);
});

test("OMCA_GLYPHS=ascii draws the Stats page from the ASCII set", async ($, on) => {
  world(on, FIXTURE, {}, { OMCA_GLYPHS: "ascii" });
  const size: Size = { columns: 80, rows: 40, placement: "dock" };
  const drawn = screen(await statsTab($, size));
  const width = usableColumns(bodyColumns(size)) - 1;
  const room = width - 37;

  expect(drawn).toEqual([
    "$2.87+  7 agent runs in 2 sessions - 1 running...",
    " ",
    `@ executor   ${"#".repeat(room)}   $2.86  3 runs   1m30s`,
    " ",
    `@ explorer   #${" ".repeat(room - 1)}  $0.01+  3 runs     15s`,
    " ",
    `@ architect  ${" ".repeat(room)} no cost   1 run   6m40s`,
    " ",
    "! executor ended 1 of 2 checked runs on a faili...",
    "! executor finished 1 of 3 runs without logging...",
    "! executor was stopped in 1 of 3 runs",
    " ",
    `Tokens per run ${"-".repeat(width - 27)} most 990k -`,
    "  #        ",
    "  #        ",
    "  #        ",
    "  #        ",
    ". # . # . .",
    keysRow(width, "Claude Code's estimate"),
  ]);
  expect(drawn.filter((row) => !isAscii(row))).toEqual([]);
});

test("a record under an old agent name counts in the row of its current name", async ($, on) => {
  const [old, current] = Object.entries(RENAMES.agents)[0] ?? ["", ""];
  world(on, {
    [`${METRICS}/${S1}/a-old.json`]: record(S1, "a-old", typed(old)),
    [`${METRICS}/${S1}/a-new.json`]: record(S1, "a-new", typed(current)),
  });
  const lines = agentLines(await statsTab($));

  expect(lines).toHaveLength(1);
  expect(lines[0]).toStartWith(`◆ ${current} `);
  expect(lines[0]).toEndWith("   $0.28  2 runs   2m00s");
  expect(lines[0]).not.toContain(old);
});
