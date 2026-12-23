import type { On, RenderSurface } from "claude-code";
import { type Engine, expect } from "claude-code/testing";
import { displayWidth } from "../../src/core/ui-kit.ts";
import { test } from "./kit.ts";
import { childrenOf, type Node, PLUGIN, textOf, usage, world } from "./world.ts";

const ENGINE_ROW = "engine's row";

const spawnOf = (n: number, type: string, description: string) =>
  ({
    tool_use_id: `toolu_${n}`,
    prompt: description,
    description,
    subagentType: `oh-my-claudeagent:${type}`,
    provider: { plugin: "oh-my-claudeagent", tier: "user" },
    parentModel: "claude-opus-5-5",
    background: true,
    fork: false,
  }) as const;

// The agent ids are `a-<n>` in spawn order. A tool call naming `slow` stays under way until `release`.
function engine(on: On): { release: () => void } {
  let spawned = 0;
  const gates: (() => void)[] = [];
  on("ui.render", ($, e) => $.ui.resolve(e).Text({ children: [ENGINE_ROW] }));
  on("agent.spawn", () => ({ model: "claude-sonnet-5-5", agentId: `a-${++spawned}` }));
  on("turn.complete", (_$, e) => ({ text: e.answer }));
  on("tool.call", async (_$, e) => {
    if (JSON.stringify(e).includes("slow")) await new Promise<void>((resolve) => gates.push(resolve));
    return { result: {}, text: "ok" } as never;
  });
  return { release: () => gates.splice(0).forEach((open) => open()) };
}

const call = ($: Engine, agentId: string, input: Record<string, unknown>) => $.tool.call({ ...input, agentId } as never);
const finish = ($: Engine, agentId: string, answer: string) =>
  $.turn.complete({ answer, durationMs: 1000, isAborted: false, turnId: `t-${agentId}`, reason: "answer", agentId, usage: usage(2000, 500) });

async function drawnRow($: Engine, id: string, rowIds: string[], columns: number | undefined, surface: RenderSurface = "terminal") {
  const ui = await $.ui.mount({
    plugin: PLUGIN,
    surface,
    component: "AgentRow",
    requestId: `row-${id}`,
    props: { id, rowIds, isHidden: false, ...(columns === undefined ? {} : { columns }) } as never,
  });
  const tree = await ui.drawn();
  await ui.unmount();
  return tree as unknown as Node;
}

const row = async ($: Engine, id: string, rowIds: string[], columns: number | undefined, surface?: RenderSurface) => textOf(await drawnRow($, id, rowIds, columns, surface));

const spread = (left: string, right: string, width: number) => `${left}${" ".repeat(width - displayWidth(left) - displayWidth(right))}${right}`;

async function twoAgents($: Engine, on: On) {
  const w = world(on, {});
  const e = engine(on);
  await $.agent.spawn(spawnOf(1, "executor", "Fix the heading parser"));
  await $.agent.spawn(spawnOf(2, "architect", "Review the ledger"));
  return { w, ...e };
}

test("the row of an agent OMCA saw start names it, its task, its trace, what it does now and how long it has run", async ($, on) => {
  const { w, release } = await twoAgents($, on);
  await w.clock.advance(20_000);
  const held = call($, "a-1", { tool: "Bash", command: "just slow" });
  await w.clock.advance(20_000);

  const tree = await drawnRow($, "a-1", ["a-1", "a-2"], 120);

  // 21 cells of trace for 120 columns, the command running since halfway; the task's column is 30% of the columns.
  expect(textOf(tree)).toBe(spread(`executor   ${"Fix the heading parser".padEnd(36)}  ${"▁".repeat(10)}${"▆".repeat(11)}  running just slow`, "40s", 120));
  const [name] = childrenOf(tree) as Node[];
  expect([textOf(name), name?.props?.["color"], name?.props?.["weight"]]).toEqual(["executor ", "green_FOR_SUBAGENTS_ONLY", "semibold"]);
  release();
  await held;
});

test("the rows under the prompt share their names' width and one span of time, so their traces line up", async ($, on) => {
  const { w } = await twoAgents($, on);
  await w.clock.advance(30_000);
  await $.agent.spawn(spawnOf(3, "explorer", "Map the router callers"));
  await w.clock.advance(30_000);
  const ids = ["a-1", "a-2", "a-3"];

  const drawn = await Promise.all(ids.map((id) => row($, id, ids, 80)));

  expect(drawn.map((text) => text.slice(0, 11))).toEqual(["executor   ", "architect  ", "explorer   "]);
  expect(drawn.map(displayWidth)).toEqual([80, 80, 80]);
  // Nine cells of name and 36 of task put every 14-cell trace at column 49, whatever each row's time takes.
  expect(drawn.map((text) => text.slice(49, 63))).toEqual(["▁".repeat(14), "▁".repeat(14), `${" ".repeat(7)}${"▁".repeat(7)}`]);
});

test("a row is measured at 80 columns where the surface gives none, and a long type is cut to 14 cells", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.agent.spawn({ ...spawnOf(1, "executor", "Survey the repo"), subagentType: "pr-review-toolkit:silent-failure-hunter" });
  await w.clock.advance(5_000);

  const text = await row($, "a-1", ["a-1"], undefined);

  expect(displayWidth(text)).toBe(80);
  expect(text).toStartWith("silent-failur…  Survey the repo");
  expect(text).toEndWith("  5s");
});

test("an ended agent's row says how it ended, its time stopped, with its secrets masked", async ($, on) => {
  const { w } = await twoAgents($, on);
  await w.clock.advance(12_000);
  await finish($, "a-1", "Rotated token=s3cr3t-value.");
  await w.clock.advance(60_000);

  const text = await row($, "a-1", ["a-1", "a-2"], 160);

  expect(text).toContain("✓ Rotated token=‹masked›");
  expect(text).not.toContain("s3cr3t");
  expect(text).toEndWith("  12s");
});

test("a row keeps the engine's drawing for an agent OMCA did not see start and on every remote surface", async ($, on) => {
  await twoAgents($, on);

  expect(await row($, "unseen", ["unseen"], 120)).toBe(ENGINE_ROW);
  for (const surface of ["desktop", "vscode", "mobile"] as const) expect(await row($, "a-1", ["a-1"], 120, surface)).toBe(ENGINE_ROW);
});

test("a screen reader gets an agent's calls in words, with no bar", async ($, on) => {
  on("session.info", () => ({ value: { transcriptPath: "", isScreenReader: true } as never }));
  await twoAgents($, on);
  await call($, "a-1", { tool: "Read", tool_use_id: "t-1", file_path: "/work/a.ts" });
  const drawn = await row($, "a-1", ["a-1", "a-2"], 120);
  expect(drawn).toContain("1 read");
  expect(drawn).not.toMatch(/[▁▂▄▆█]/);
});
