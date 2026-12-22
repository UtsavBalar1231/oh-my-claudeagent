import type { RenderElement } from "claude-code";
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
  rows,
  run,
  type Size,
  SIZES,
  spreadRows,
  textOf,
  topRows,
  world,
  write,
} from "./world.ts";

const METRICS = `${ROOT}/.omca/metrics`;
const DOCK_200: Size = { columns: 200, rows: 50, placement: "dock" };
const STACKED: Size = { columns: 160, rows: 50, placement: "dock" };
const STACKED_WIDTH = usableColumns(bodyColumns(STACKED));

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

const FIXTURE = {
  [`${METRICS}/${S1}/a-e1.json`]: record(S1, "a-e1", { duration_ms: 60_000, ...PASSED }),
  [`${METRICS}/${S1}/a-e2.json`]: record(S1, "a-e2", { duration_ms: 240_000, input_tokens: 900_000, output_tokens: 90_000, estimated_cost_usd: 2.7, ...FAILED }),
  [`${METRICS}/${S1}/a-x1.json`]: record(S1, "a-x1", { ...EXPLORE, duration_ms: 20_000, input_tokens: 8_000, output_tokens: 1_000, estimated_cost_usd: 0.013 }),
  [`${METRICS}/${S1}/a-o1.json`]: record(S1, "a-o1", { ...ARCHITECT, duration_ms: 400_000, input_tokens: 120_000, output_tokens: 9_000 }),
  [`${METRICS}/${S1}/broken.json`]: '{"session_id": "',
  [`${METRICS}/${S2}/a-e3.json`]: record(S2, "a-e3", { outcome: "aborted", duration_ms: 90_000, input_tokens: 5_000, output_tokens: 500, estimated_cost_usd: 0.015, evidence_logged: false }),
  [`${METRICS}/${S2}/a-x2.json`]: record(S2, "a-x2", { ...EXPLORE, outcome: "empty", model: "gateway-small", duration_ms: 10_000, input_tokens: 3_000, output_tokens: 0, estimated_cost_usd: null }),
  [`${METRICS}/${S2}/a-x3.json`]: record(S2, "a-x3", { ...EXPLORE, outcome: "running", ended_at: null, duration_ms: null, input_tokens: 0, output_tokens: 0, estimated_cost_usd: null, evidence_logged: null }),
  [`${METRICS}/${S2}/notes.txt`]: "not a record",
};

const FILES = {
  [`${METRICS}/${S1}/a-1.json`]: record(S1, "a-1", { started_at: "2026-10-01T09:00:00.000Z", ...PASSED }),
  [`${METRICS}/${S1}/a-2.json`]: record(S1, "a-2", { started_at: "2026-10-01T09:10:00.000Z", input_tokens: 400_000, output_tokens: 20_000, estimated_cost_usd: 1.2, ...FAILED }),
  [`${METRICS}/${S1}/a-3.json`]: record(S1, "a-3", { ...EXPLORE, started_at: "2026-10-01T09:05:00.000Z", input_tokens: 9_000, output_tokens: 1_000, estimated_cost_usd: 0.014 }),
  [`${METRICS}/${S1}/a-4.json`]: record(S1, "a-4", { ...ARCHITECT, started_at: "2026-10-01T09:20:00.000Z", input_tokens: 200_000, output_tokens: 10_000, outcome: "aborted" }),
};

const GREEN = "green_FOR_SUBAGENTS_ONLY";
const BLUE = "blue_FOR_SUBAGENTS_ONLY";
const PURPLE = "purple_FOR_SUBAGENTS_ONLY";

const text = (props: Record<string, unknown>, run: string) => ({ type: "Text", ...(Object.keys(props).length === 0 ? {} : { props }), children: [run] });
// Plain and muted text lights to `text` under the pointer; a piece in a state or roster colour keeps it.
const lit = (props: Record<string, unknown>, run: string) =>
  props["color"] === undefined || props["color"] === "inactive" ? { ...text(props, run), hover: { color: "text" } } : text(props, run);
const line = (...pieces: unknown[]) => ({ type: "Text", props: { wrap: "truncate-end" }, children: pieces });
const row = (key: string, ...pieces: unknown[]) => ({
  type: "Box",
  props: { key, flexDirection: "row" },
  hover: { backgroundColor: "selectionBg" },
  children: [line(...pieces)],
});
const card = (key: string, border: string, width: number, title: string, ...children: unknown[]) => ({
  type: "Box",
  props: { key, flexDirection: "column", borderStyle: "round", borderColor: border, paddingX: 1, width },
  children: [text({ weight: "semibold", color: "text", wrap: "truncate-end" }, title), ...children],
});

async function statsTab($: Engine, size: Size = DOCK_200): Promise<RenderElement> {
  await $.command.run(run("stats", size.columns));
  const ui = await $.ui.mount(pane("terminal", size));
  const tree = await ui.drawn();
  await ui.unmount();
  return tree;
}

test("the agents card draws each agent's glyph in its roster color with the name in text, a bar of its runs, evidence for the executor and n/a for read-only roles, and outcomes with their glyphs in tone", async ($, on) => {
  world(on, FILES);
  const agents = nodeByKey(await statsTab($), "stats-agents");
  const gap = lit({}, "  ");

  expect(childrenOf(agents ?? { type: "" })).toEqual([
    text({ weight: "semibold", color: "text", wrap: "truncate-end" }, "Agents · 3 types"),
    text({ dimColor: true }, "  agent                  runs  median  tokens  est. cost  held  evidence  outcomes    "),
    row(
      "stats-oh-my-claudeagent:executor",
      lit({ color: GREEN }, "◆ "),
      lit({}, "executor "),
      gap,
      lit({ color: GREEN }, "██████████"),
      gap,
      lit({}, "   2"),
      gap,
      lit({}, " 2m00s"),
      gap,
      lit({}, "  466k"),
      gap,
      lit({}, "    $1.34"),
      gap,
      lit({ color: "warning" }, " 50%"),
      gap,
      lit({ color: "success" }, "  ✓"),
      lit({}, " 100%"),
      gap,
      lit({ color: "success" }, "✓ "),
      lit({}, "2 "),
      lit({ color: "inactive" }, "✗ "),
      lit({ color: "inactive" }, "0 "),
      lit({ color: "inactive" }, "! "),
      lit({ color: "inactive" }, "0 "),
    ),
    row(
      "stats-oh-my-claudeagent:architect",
      lit({ color: PURPLE }, "◆ "),
      lit({}, "architect"),
      gap,
      lit({ color: PURPLE }, "█████"),
      lit({ color: "subtle" }, "█████"),
      gap,
      lit({}, "   1"),
      gap,
      lit({}, " 2m00s"),
      gap,
      lit({}, "  210k"),
      gap,
      lit({ color: "inactive" }, "      n/a"),
      gap,
      lit({ color: "inactive" }, " n/a"),
      gap,
      lit({ color: "inactive" }, "     n/a"),
      gap,
      lit({ color: "inactive" }, "✓ "),
      lit({ color: "inactive" }, "0 "),
      lit({ color: "error" }, "✗ "),
      lit({}, "1 "),
      lit({ color: "inactive" }, "! "),
      lit({ color: "inactive" }, "0 "),
    ),
    row(
      "stats-oh-my-claudeagent:explorer",
      lit({ color: BLUE }, "◆ "),
      lit({}, "explorer "),
      gap,
      lit({ color: BLUE }, "█████"),
      lit({ color: "subtle" }, "█████"),
      gap,
      lit({}, "   1"),
      gap,
      lit({}, " 2m00s"),
      gap,
      lit({}, " 10.0k"),
      gap,
      lit({}, "    $0.01"),
      gap,
      lit({ color: "inactive" }, " n/a"),
      gap,
      lit({ color: "inactive" }, "     n/a"),
      gap,
      lit({ color: "success" }, "✓ "),
      lit({}, "1 "),
      lit({ color: "inactive" }, "✗ "),
      lit({ color: "inactive" }, "0 "),
      lit({ color: "inactive" }, "! "),
      lit({ color: "inactive" }, "0 "),
    ),
  ]);
});

test("the tokens card draws one cell per finished delegation, oldest first, in its agent's color, and the peak", async ($, on) => {
  world(on, { ...FILES, [`${METRICS}/${S1}/a-5.json`]: record(S1, "a-5", { outcome: "running", ended_at: null, duration_ms: null, estimated_cost_usd: null, evidence_logged: null }) });
  const tokens = nodeByKey(await statsTab($, STACKED), "stats-tokens");

  expect(tokens).toEqual(
    card(
      "stats-tokens",
      "permission",
      STACKED_WIDTH,
      "Tokens per delegation · 4 delegations",
      line(
        text({ color: GREEN }, "▂"),
        text({ color: BLUE }, "▁"),
        text({ color: GREEN }, "█"),
        text({ color: PURPLE }, "▅"),
        text({ color: "inactive" }, " peak 420k"),
      ),
    ),
  );
});

test("the cost card totals the priced runs, splits its meter by agent with the costliest first with no legend under it, and names what it leaves out", async ($, on) => {
  world(on, FILES);
  const cost = nodeByKey(await statsTab($, STACKED), "stats-cost");

  expect(cost).toEqual(
    card(
      "stats-cost",
      "success",
      STACKED_WIDTH,
      "Estimated cost",
      line(text({ weight: "semibold" }, "$1.35+"), text({}, " "), text({ color: GREEN }, "█".repeat(55)), text({ color: BLUE }, "█")),
      text({ dimColor: true, wrap: "wrap" }, "n/a: no cost from Claude Code · Claude Code's estimate"),
    ),
  );
});

test("with no priced run the cost card says so in the warn tone and shows no figure", async ($, on) => {
  world(on, { [`${METRICS}/${S1}/a-4.json`]: FILES[`${METRICS}/${S1}/a-4.json`] ?? "" });
  const cost = nodeByKey(await statsTab($, STACKED), "stats-cost");

  expect(cost).toEqual(
    card("stats-cost", "warning", STACKED_WIDTH, "Estimated cost", text({ dimColor: true, wrap: "wrap" }, "No finished run has a cost from Claude Code, so no cost is shown")),
  );
});

test("at the split tier the tokens card takes half the body and the cost card the rest, so the pair is as wide as the agents card", async ($, on) => {
  world(on, FILES);
  const split: Size = { columns: 200, rows: 50, placement: "inline" };
  const tree = await statsTab($, split);
  const lower = nodeByKey(tree, "stats-lower");
  const width = usableColumns(bodyColumns(split));
  const half = Math.floor((width - 2) / 2);

  expect(nodeByKey(tree, "stats-agents")?.props?.["width"]).toBe(width);
  expect(lower?.props).toEqual({ key: "stats-lower", flexDirection: "row", columnGap: 2, width });
  expect(childrenOf(lower ?? { type: "" }).map((child) => (isNode(child) ? [child.props?.["key"], child.props?.["width"]] : []))).toEqual([
    ["stats-tokens", half],
    ["stats-cost", width - 2 - half],
  ]);
  expect(width - 2 - half).toBe(half + 1);
});

test("a drawn table's only key is r, and after the stats atom resets the page says it is reading, with no key", async ($, on) => {
  const atoms = resettableState(on);
  world(on, FILES);
  await $.command.run(run("stats"));
  const ui = await $.ui.mount(pane("terminal", DOCK_200));
  const keys = async () => (await ui.findAll({ type: "Button" })).flatMap((found) => (/^\d$/.test(String(found.props["hotkey"])) ? [] : [found.props["hotkey"]]));
  expect(await keys()).toEqual(["r"]);

  atoms.reset("stats");
  await ui.redraw();
  expect(topRows(await ui.drawn()).slice(2)).toEqual([text({ color: "inactive", dimColor: true }, "Reading the delegation records…")]);
  expect(rows(await ui.drawn())).toHaveLength(3);
  expect(await keys()).toEqual([]);
  await ui.unmount();
});

test("a table taller than its window draws a more-below cue over the window's last row, until the engine's own height says the end shows", async ($, on) => {
  world(on, FILES);
  on("ui.scroll", () => ({}));
  await $.command.run(run("stats", 120));
  const SHORT: Size = { columns: 120, rows: 20, placement: "dock" };
  const mount = pane("terminal", SHORT);
  const ui = (offset: number) => $.ui.mount({ ...mount, props: { ...mount.props, scroll: { offset, bodyRows: 16 } } });
  const cueAt = async (offset: number) => {
    const drawn = await ui(offset);
    const cue = nodeByKey(await drawn.drawn(), "more-cue");
    await drawn.unmount();
    return cue;
  };

  const cue = await cueAt(0);
  expect(cue?.props).toEqual({ key: "more-cue", position: "absolute", top: 15, left: 0, width: bodyColumns(SHORT) - 3 });
  expect(childrenOf(cue ?? { type: "" })).toEqual([text({ dimColor: true }, "  ↓ more · ↑↓ scroll".padEnd(bodyColumns(SHORT) - 3))]);
  expect((await cueAt(2))?.props?.["top"]).toBe(17);
  expect(await cueAt(40)).toBeUndefined();

  const drawn = await ui(0);
  await $.ui.scroll({ component: "Pane", requestId: "omca", offset: 0, by: 1, bodyRows: 16, contentRows: 16, origin: { kind: "person" } });
  await drawn.redraw();
  expect(nodeByKey(await drawn.drawn(), "more-cue")).toBeUndefined();
  await drawn.unmount();
});

const SURFACES = ["terminal", "desktop"] as const;

test("the Stats page aggregates two sessions by agent type with exact rows, on the terminal and the desktop", async ($, on) => {
  world(on, FIXTURE);
  expect(await $.command.run(run("stats", 200))).toEqual({});
  const summary = "7 delegations in 2 sessions · 1 running · 1 unreadable record skipped";

  const notes = "+ excludes 1 unpriced run · n/a: no cost from Claude Code · Claude Code's estimate";
  const agents = [
    "Agents · 3 types",
    "  agent                  runs  median  tokens  est. cost  held  evidence  outcomes    ",
    `◆ executor   ${"█".repeat(10)}     3   1m30s    1.0M      $2.86   50%     ! 67%  ✓ 2 ✗ 1 ! 0 `,
    `◆ explorer   ${"█".repeat(10)}     3     15s   12.0k     $0.01+   n/a       n/a  ✓ 1 ✗ 0 ! 1 `,
    `◆ architect  ${"█".repeat(10)}     1   6m40s    129k        n/a   n/a       n/a  ✓ 1 ✗ 0 ! 0 `,
  ];
  const fromSummary = (all: readonly string[], first: string) => all.slice(all.findIndex((text) => text.startsWith(first)));

  for (const surface of SURFACES) {
    const wide = await $.ui.mount(pane(surface, DOCK_200));
    const tree = await wide.drawn();
    expect(fromSummary(spreadRows(tree), summary).slice(0, 6)).toEqual([summary, ...agents]);
    expect(linesOf(tree, "stats-tokens")).toEqual(["Tokens per delegation · 6 delegations", "▁█▁▂▁▁ peak 990k"]);
    expect(linesOf(tree, "stats-cost")).toEqual(["Estimated cost", `$2.87+ ${"█".repeat(36)}`, notes]);
    await wide.unmount();

    const narrow = await $.ui.mount(pane(surface, { columns: 120, rows: 40, placement: "dock" }));
    expect(fromSummary(spreadRows(await narrow.drawn()), "7 delegations")).toEqual([
      "7 delegations in 2 sessions · 1 running · 1 skipped",
      "Agents · 3 types",
      "  agent      runs  est. cost  held  evidence",
      "◆ executor      3      $2.86   50%     ! 67%",
      "◆ explorer      3     $0.01+   n/a       n/a",
      "◆ architect     1        n/a   n/a       n/a",
      "Tokens per delegation · 6 delegations",
      "▁█▁▂▁▁ peak 990k",
      "Estimated cost",
      `$2.87+ ${"█".repeat(40)}`,
      notes,
      "r: Reload",
    ]);
    await narrow.unmount();
  }
});

const priced = (types: readonly (readonly [string, number])[]): Record<string, string> =>
  Object.fromEntries(
    types.map(([name, cost]) => [`${METRICS}/${S1}/${name}.json`, record(S1, name, { agent_type: `oh-my-claudeagent:${name}`, estimated_cost_usd: cost })]),
  );
const linesOf = (tree: RenderElement, key: string): string[] => childrenOf(nodeByKey(tree, key) ?? { type: "" }).map(textOf);
const agentRows = (tree: RenderElement) => linesOf(tree, "stats-agents");
const costLines = (tree: RenderElement) => linesOf(tree, "stats-cost");

test("an outcome cell is as wide as the widest count and a space, so two digits never touch the next glyph", async ($, on) => {
  world(on, {
    ...Object.fromEntries(Array.from({ length: 12 }, (_, n) => [`${METRICS}/${S1}/c${n}.json`, record(S1, `c${n}`, {})])),
    [`${METRICS}/${S1}/x.json`]: record(S1, "x", { agent_type: "oh-my-claudeagent:explorer", outcome: "aborted" }),
  });
  const [head, executor, explorer] = agentRows(await statsTab($, DOCK_200)).slice(1);

  expect(head?.endsWith("  outcomes       ")).toBe(true);
  expect(executor?.endsWith("  ✓ 12 ✗ 0  ! 0  ")).toBe(true);
  expect(explorer?.endsWith("  ✓ 0  ✗ 1  ! 0  ")).toBe(true);
});

test("held is the share of the delegations that ran a check whose last check passed and whose task stayed closed, and n/a where none ran one", async ($, on) => {
  const type = (name: string) => ({ agent_type: `oh-my-claudeagent:${name}` });
  const files = (name: string, ...fields: Partial<MetricsRecord>[]) =>
    fields.map((own, n) => [`${METRICS}/${S1}/${name}${n}.json`, record(S1, `${name}${n}`, { ...type(name), ...own })] as const);
  world(
    on,
    Object.fromEntries([
      ...files("executor", PASSED, PASSED, PASSED, { ...PASSED, reopened: true }, {}),
      ...files("build-fixer", FAILED, { ...PASSED, last_check_exit: null }),
      ...files("architect", {}, { outcome: "running", ended_at: null, duration_ms: null, estimated_cost_usd: null, evidence_logged: null, ...PASSED }),
      ...files("explorer", PASSED),
    ]),
  );
  const [head = "", ...table] = agentRows(await statsTab($, DOCK_200)).slice(1);
  const at = head.indexOf("held");
  const held = Object.fromEntries(table.map((text) => [text.slice(2).trim().split(" ")[0], text.slice(at, at + 4)]));
  expect(held).toEqual({ executor: " 75%", "build-fixer": "  0%", explorer: "100%", architect: " n/a" });
});

test("the columns give way until the longest name has twenty cells, and a later column that still fits comes back", async ($, on) => {
  const long = "claude-code-guide-extended-edition";
  world(on, priced([[long, 1], ["executor", 2]]));
  const lines = agentRows(await statsTab($, STACKED));

  expect(lines[1]).toBe(`  ${"agent".padEnd(20)}  runs  median  est. cost  held  evidence`);
  expect(lines.slice(2).map((text) => text.slice(0, 26))).toEqual([`◆ ${long.slice(0, 19)}…    `, "◆ executor".padEnd(26)]);
});

test("the cost card holds only its total and meter and its notes, however many agents it prices and however many rows are spare", async ($, on) => {
  const names = Array.from({ length: 12 }, (_, n) => [`agent-${String(n).padStart(2, "0")}`, 12 - n] as const);
  world(on, priced(names));
  const notes = "Claude Code's estimate";

  for (const rows of [50, 30]) {
    const lines = costLines(await statsTab($, { columns: 200, rows, placement: "dock" }));
    expect(lines).toEqual(["Estimated cost", `$78.00 ${"█".repeat(36)}`, notes]);
  }
});

test("the ASCII meter marks the seven costliest agents and merges the rest as other, with no legend under it", async ($, on) => {
  const names = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"].map((name, n) => [`agent-${name}`, 20 - n * 2] as const);
  world(on, priced(names), {}, { OMCA_GLYPHS: "ascii" });
  const tree = await statsTab($, STACKED);
  const lines = costLines(tree);
  const [meter, ...rest] = lines.slice(1);

  expect(meter?.startsWith("$110.00 [")).toBe(true);
  for (const mark of ["#", "=", "+", "*", "%", "&", "~", "o"]) expect(meter?.includes(mark), mark).toBe(true);
  expect(rest).toEqual(["Claude Code's estimate"]);
  const marks = agentRows(tree).filter((row) => row.includes("agent-")).map((row) => row.slice(0, 1));
  expect(marks).toEqual(["#", "=", "+", "*", "%", "&", "~", "o", "o", "o"]);
});

const ROLES = ["executor", "build-fixer", "explorer", "researcher", "viewer", "analyzer", "architect", "planner", "reviewer", "custom-agent"] as const;
const WITH_EVIDENCE = ["executor", "build-fixer"];
const piecesOf = (tree: RenderElement, role: string): unknown[] => {
  const line = childrenOf(nodeByKey(tree, `stats-oh-my-claudeagent:${role}`) ?? { type: "" })[0];
  return isNode(line) ? childrenOf(line) : [];
};
const keysOf = (node: unknown): unknown[] => (isNode(node) ? childrenOf(node).map((child) => (isNode(child) ? child.props?.["key"] : undefined)) : []);

test("only the roles that change code show an evidence rate and its mark, every other role reads n/a in the muted style with no mark", async ($, on) => {
  world(on, priced(ROLES.map((name) => [name, 0.14] as const)));
  const tree = await statsTab($, DOCK_200);

  for (const role of ROLES) {
    const pieces = piecesOf(tree, role);
    if (WITH_EVIDENCE.includes(role)) {
      expect(pieces, role).toContainEqual(lit({ color: "success" }, "  ✓"));
      expect(pieces, role).toContainEqual(lit({}, " 100%"));
      expect(pieces, role).not.toContainEqual(lit({ color: "inactive" }, "     n/a"));
    } else {
      expect(pieces, role).toContainEqual(lit({ color: "inactive" }, "     n/a"));
      expect(pieces, role).not.toContainEqual(lit({}, " 100%"));
      expect(pieces, role).not.toContainEqual(lit({ color: "success" }, "  ✓"));
    }
  }
});

test("a delegation still running shows the muted dot in the evidence column, whatever its role", async ($, on) => {
  world(on, {
    [`${METRICS}/${S1}/a-1.json`]: record(S1, "a-1", { outcome: "running", ended_at: null, duration_ms: null, estimated_cost_usd: null, evidence_logged: null }),
  });

  expect(piecesOf(await statsTab($, DOCK_200), "executor")).toContainEqual(lit({ color: "inactive" }, "       ·"));
});

test("the tokens card counts one delegation in the singular", async ($, on) => {
  world(on, { [`${METRICS}/${S1}/a-1.json`]: record(S1, "a-1", {}) });
  expect(linesOf(await statsTab($, STACKED), "stats-tokens")[0]).toBe("Tokens per delegation · 1 delegation");
});

test("a tokens strip too long for the card says how many of the delegations it shows", async ($, on) => {
  const many = Array.from({ length: 80 }, (_, n) => [`${METRICS}/${S1}/m${n}.json`, record(S1, `m${n}`, { started_at: `2026-10-01T09:${String(n % 60).padStart(2, "0")}:00.000Z` })] as const);
  world(on, Object.fromEntries(many));
  const note = " peak 46.0k";
  const shown = STACKED_WIDTH - 4 - note.length;
  expect(linesOf(await statsTab($, STACKED), "stats-tokens")[0]).toBe(`Tokens per delegation · last ${shown} of 80 delegations`);
});

test("on a remote surface the stacked cards sit in a column with a row between them, and the terminal draws them with none", async ($, on) => {
  world(on, FILES);

  await $.command.run(run("stats", STACKED.columns));
  for (const surface of ["desktop", "terminal"] as const) {
    const ui = await $.ui.mount(pane(surface, STACKED));
    const tree = await ui.drawn();
    const cards = nodeByKey(tree, "stats-cards");
    if (surface === "desktop") {
      expect(cards?.props).toEqual({ key: "stats-cards", flexDirection: "column", rowGap: "md" });
      expect(keysOf(cards)).toEqual(["stats-agents", "stats-tokens", "stats-cost"]);
    } else {
      expect(cards).toBeUndefined();
      expect(keysOf(tree).filter((key) => typeof key === "string" && key.startsWith("stats-"))).toEqual(["stats-agents", "stats-tokens", "stats-cost"]);
    }
    await ui.unmount();
  }
});

test("on a remote surface at the split tier the agents card and the pair of cards below it are spaced by a row too", async ($, on) => {
  world(on, FILES);
  await $.command.run(run("stats", 200));
  const ui = await $.ui.mount(pane("desktop", { columns: 200, rows: 50, placement: "inline" }));
  const cards = nodeByKey(await ui.drawn(), "stats-cards");

  expect(cards?.props).toEqual({ key: "stats-cards", flexDirection: "column", rowGap: "md" });
  expect(keysOf(cards)).toEqual(["stats-agents", "stats-lower"]);
  await ui.unmount();
});

test("below eight body rows the agents card has no frame, title or column header, so its rows show", async ($, on) => {
  world(on, FILES);
  const framed = await statsTab($, { columns: 200, rows: 13, placement: "dock" });
  expect(nodeByKey(framed, "stats-agents")?.props?.["borderStyle"]).toBe("round");
  expect(agentRows(framed)[0]).toBe("Agents · 3 types");

  const bare = await statsTab($, { columns: 200, rows: 12, placement: "dock" });
  expect(nodeByKey(bare, "stats-agents")?.props).toEqual({ key: "stats-agents", flexDirection: "column" });
  expect(agentRows(bare).map((text) => text.slice(0, 10))).toEqual(["◆ executor", "◆ architec", "◆ explorer"]);
});

test("Stats rows stay inside the body less the gutter at every size, docked and inline, on both surfaces", async ($, on) => {
  world(on, { ...FIXTURE, [`${METRICS}/${S2}/a-m1.json`]: record(S2, "a-m1", { agent_type: "oh-my-claudeagent:viewer" }) });
  await $.command.run(run("stats"));

  for (const size of SIZES) {
    for (const surface of SURFACES) {
      const room = usableColumns(bodyColumns(size));
      const ui = await $.ui.mount(pane(surface, size));
      for (const child of topRows(await ui.drawn())) {
        expect(cellsAcross(child), `${size.columns} ${size.placement} ${surface}`).toBeLessThanOrEqual(room);
      }
      await ui.unmount();
    }
  }
});

test("/omca stats reads the records afresh each time, r reloads a drawn table, and a failed read shows its reason", async ($, on) => {
  const w = world(on);
  await $.command.run(run("stats"));
  const ui = await $.ui.mount(pane("terminal", { columns: 120, rows: 40, placement: "dock" }));
  const body = async () => {
    const all = rows(await ui.drawn());
    return all.slice(all.findIndex((text) => text.startsWith("─")) + 1);
  };

  expect(await body()).toEqual(["No delegation statistics have been collected yet.", "r: Reload"]);

  write(w, `${METRICS}/${S1}/broken.json`, "{");
  await ui.press({ key: "1" });
  await $.command.run(run("stats"));
  expect(await body()).toEqual(["No delegation statistics have been collected yet.", "1 unreadable record skipped", "r: Reload"]);

  write(w, `${METRICS}/${S1}/a-e1.json`, record(S1, "a-e1", {}));
  await ui.press({ key: "1" });
  await $.command.run(run("stats"));
  expect((await body())[0]).toBe("1 delegation in 1 session · 1 skipped");

  w.files.clear();
  write(w, METRICS, "a file where the directory belongs");
  await ui.press({ key: "r" });
  expect(await body()).toEqual(["✗ Could not read .omca/metrics: ENOENT: no such di…", "r: Reload"]);
  await ui.unmount();
});

test("OMCA_GLYPHS=ascii draws the Stats page from the ASCII set", async ($, on) => {
  world(on, FIXTURE, {}, { OMCA_GLYPHS: "ascii" });
  await $.command.run(run("stats", 80));
  const ui = await $.ui.mount(pane("terminal", { columns: 80, rows: 40, placement: "inline" }));
  const drawn = spreadRows(await ui.drawn());
  expect(drawn.slice(1, 12)).toEqual([
    "7 delegations in 2 sessions - 1 running - 1 unreadable record skipped",
    "Agents - 3 types",
    "  agent                  runs  median  est. cost  held  evidence",
    "# executor   [########]     3   1m30s      $2.86   50%     ! 67%",
    "= explorer   [########]     3     15s     $0.01+   n/a       n/a",
    "@ architect  [###.....]     1   6m40s        n/a   n/a       n/a",
    "Tokens per delegation - 6 delegations",
    ".@.:.. peak 990k",
    "Estimated cost",
    `$2.87+ [${"#".repeat(59)}=]`,
    "+ excludes 1 unpriced run - n/a: no cost from Claude Code - Claude Code's estimate",
  ]);
  expect(drawn.filter((row) => !isAscii(row))).toEqual([]);
  await ui.unmount();
});

test("a record under an old agent name counts in the row of its current name", async ($, on) => {
  const [old, current] = Object.entries(RENAMES.agents)[0] ?? ["", ""];
  world(on, {
    [`${METRICS}/${S1}/a-old.json`]: record(S1, "a-old", { agent_type: `oh-my-claudeagent:${old}` }),
    [`${METRICS}/${S1}/a-new.json`]: record(S1, "a-new", { agent_type: `oh-my-claudeagent:${current}` }),
  });
  await $.command.run(run("stats"));
  const ui = await $.ui.mount(pane("terminal", DOCK_200));
  const drawn = agentRows(await ui.drawn());
  expect(drawn.filter((row) => row.includes(`${current} `))).toHaveLength(1);
  expect(drawn.some((row) => row.includes(old))).toBe(false);
  expect(drawn.some((row) => row.includes("1 type"))).toBe(true);
  await ui.unmount();
});
