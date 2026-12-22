import type { On, PluginState, SessionMessage } from "claude-code";
import { type Engine, expect, test } from "claude-code/testing";
import { KEPT_NOTICES } from "../../hooks/agent-rows.ts";
import { costOf, isKeptShape, keepLive } from "../../hooks/agents-tracker.ts";
import { drain, pane, PLUGIN, POSIX, run, SESSION, type Size, usage, world, write, type World } from "./world.ts";

type State = PluginState["oh-my-claudeagent"];
type Kept = "agents" | "lanes" | "notices" | "pages" | "runs";

const KEPT: readonly Kept[] = ["agents", "lanes", "notices", "pages", "runs"];
const DOCK_120: Size = { columns: 120, rows: 40, placement: "dock" };
const STARTED = Date.UTC(2026, 9, 2, 12, 0, 0);

// Text that keeps every character through the masks and costs an escape for each quote.
const words = (length: number) => 'fix the "parser" now '.repeat(Math.ceil(length / 21)).slice(0, length);

const spawnOf = (n: number, description = `Agent ${n}`, prompt = `Agent ${n}.`) =>
  ({
    tool_use_id: `toolu_${n}`,
    prompt,
    description,
    subagentType: "oh-my-claudeagent:architect",
    provider: { plugin: PLUGIN, tier: "user" },
    parentModel: "claude-opus-5-5",
    background: true,
    fork: false,
  }) as const;

// Each agent is `<prefix>-<n>` in spawn order, a prefix per test so no module state of an earlier test is
// read as this one's. Its one step calls a tool with a 200-cell detail and says a 200-cell line.
function engine(on: On, prefix: string): void {
  let spawned = 0;
  on("agent.spawn", () => ({ model: "claude-sonnet-5-5", agentId: `${prefix}-${++spawned}` }));
  on("turn.step", async function* (_$, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: words(300),
      toolUses: [{ name: "Bash", input: { command: words(300) } }],
      stopReason: "tool_use",
      usage: usage(1200, 300),
    };
  });
  on("turn.complete", (_$, e) => ({ text: e.answer }));
  on("tool.call", () => ({ result: {}, text: "ok" }));
  on("session.start", (_$, e) => ({ cwd: e.cwd }));
}

const step = ($: Engine, agentId: string) =>
  drain($.turn.step({ turnId: `t-${agentId}`, index: 0, model: "claude-sonnet-5-5", effort: "high", messageCount: 1, agentId }));

const finish = ($: Engine, agentId: string, answer: string) =>
  $.turn.complete({ answer, durationMs: 1000, isAborted: false, turnId: `t-${agentId}`, reason: "answer", agentId, usage: usage(2000, 500) });

// The engine's types drop `agentId` from a tool call's input; its loop carries it, and so does the test engine.
const call = ($: Engine, agentId: string, input: Record<string, unknown>) => $.tool.call({ ...input, agentId } as never);

const message = (role: "user" | "assistant", text: string): SessionMessage => ({ role, text, toolUses: [] });

const start = ($: Engine) => $.session.start({ cwd: "/work", surface: "terminal", isInteractive: true });

// A task call of the conversation's own takes its run on, which writes the kept `runs`.
async function takeRun($: Engine, w: World): Promise<void> {
  const task = { id: "1", subject: "Parse", description: "", activeForm: "", status: "pending", blocks: [], blockedBy: [], metadata: { run: "parser" } };
  write(w, `${POSIX.home}/.claude/tasks/${SESSION}/1.json`, JSON.stringify(task));
  await $.tool.call({ tool: "TaskUpdate", taskId: "1", status: "in_progress" });
}

// Every write of the plugin's atoms with its options, and each atom's last value; the write still reaches the kit.
function watch(on: On) {
  const writes: { key: string; lasts: string | undefined }[] = [];
  const last = new Map<string, unknown>();
  on("state.set", (_$, e, next) => (writes.push({ key: e.key, lasts: e.lasts }), last.set(e.key, e.value), next(e)));
  return { writes, read: <K extends Kept>(key: K) => last.get(key) as State[K] | undefined };
}

const isKept = (key: string): boolean => (KEPT as readonly string[]).includes(key);

test("every write of the five kept atoms lasts with the transcript, and no other atom's does", async ($, on) => {
  const w = world(on, {});
  engine(on, "lasts");
  const state = watch(on);
  await $.command.run(run(""));
  await takeRun($, w);
  await $.agent.spawn(spawnOf(1));
  await step($, "lasts-1");
  w.conversations.set("lasts-1", [message("user", "Agent 1."), message("assistant", "Done.")]);
  await finish($, "lasts-1", "Done.");

  const kept = state.writes.filter(({ key }) => isKept(key));
  expect([...new Set(kept.map(({ key }) => key))].sort()).toEqual([...KEPT]);
  expect(kept.every(({ lasts }) => lasts === "transcript")).toBe(true);
  const others = state.writes.filter(({ key }) => !isKept(key));
  expect(others.length).toBeGreaterThan(0);
  expect(others.every(({ lasts }) => lasts === undefined)).toBe(true);
});

test(
  "200 agents with full pages, lanes and notices keep each kept value under 100,000 characters and the four under 350,000",
  { timeoutMs: 300_000 },
  async ($, on) => {
    const w = world(on, {});
    engine(on, "size");
    const state = watch(on);
    for (let n = 1; n <= 200; n++) {
      const id = `size-${n}`;
      await $.agent.spawn(spawnOf(n, words(300), words(9_000)));
      w.conversations.set(id, [message("user", words(9_000)), message("assistant", words(5_000))]);
      await Promise.all(Array.from({ length: 120 }, () => call($, id, { tool: "Bash", command: words(300) })));
      await step($, id);
      await w.clock.advance(1_000);
      await finish($, id, words(300));
    }

    const [agents, lanes, notices, pages] = [state.read("agents"), state.read("lanes"), state.read("notices"), state.read("pages")];
    const page = pages?.["size-200"];
    expect([page?.brief.length, page?.reply.length, page?.calls.length]).toEqual([8192, 4096, 120]);
    const lane = lanes?.["size-200"];
    // The prompt is cut at 400 cells, less the space before its ellipsis; a finished lane holds no tool.
    expect([lane?.prompt.length, lane?.output.length, lane?.result.length]).toEqual([399, 200, 200]);
    expect(Object.keys(notices ?? {})).toHaveLength(KEPT_NOTICES);
    expect([notices?.["size-200"]?.description.length, notices?.["size-200"]?.result.length]).toEqual([200, 200]);
    const [agentsSize = 0, lanesSize = 0, noticesSize = 0, pagesSize = 0] = [agents, lanes, notices, pages].map((value) => JSON.stringify(value).length);
    expect([agentsSize, lanesSize, pagesSize].every((size) => size <= 90_000)).toBe(true);
    expect(noticesSize).toBeLessThan(100_000);
    expect(agentsSize + lanesSize + noticesSize + pagesSize).toBeLessThan(350_000);
  },
);

test("past their budgets agents and lanes drop the oldest finished rows, the same in both, and keep every running row", { timeoutMs: 120_000 }, async ($, on) => {
  const w = world(on, {});
  engine(on, "cap");
  const state = watch(on);
  for (let n = 1; n <= 5; n++) await $.agent.spawn(spawnOf(n, `Running ${n}`, words(9_000)));
  for (let n = 6; n <= 125; n++) {
    await $.agent.spawn(spawnOf(n, `Finished ${n}`, words(9_000)));
    await step($, `cap-${n}`);
    await w.clock.advance(1_000);
    await finish($, `cap-${n}`, words(300));
  }

  const [agents = {}, lanes = {}] = [state.read("agents"), state.read("lanes")];
  expect(Object.keys(lanes).sort()).toEqual(Object.keys(agents).sort());
  const running = ["cap-1", "cap-2", "cap-3", "cap-4", "cap-5"];
  expect(running.map((id) => agents[id]?.endedAt)).toEqual([null, null, null, null, null]);
  const finished = Object.keys(agents)
    .filter((id) => !running.includes(id))
    .map((id) => Number(id.slice("cap-".length)))
    .sort((a, b) => a - b);
  const oldest = finished[0] ?? 0;
  expect(oldest).toBeGreaterThan(6);
  expect(finished).toEqual(Array.from({ length: 126 - oldest }, (_, n) => oldest + n));
  expect(JSON.stringify(agents).length).toBeLessThanOrEqual(90_000);
  expect(JSON.stringify(lanes).length).toBeLessThanOrEqual(90_000);
});

test("an agent whose description is over 100,000 characters still gets its row, with the description cut to 200 cells", async ($, on) => {
  world(on, {});
  engine(on, "long");
  const state = watch(on);
  await $.agent.spawn(spawnOf(1, words(150_000), "Fix it."));

  const row = state.read("agents")?.["long-1"];
  expect(row?.status).toBe("running");
  expect(row?.description.length).toBeLessThanOrEqual(200);
  expect(JSON.stringify(state.read("agents")).length).toBeLessThan(100_000);
});

// The test kit cannot raise a `state.set` as the engine does on a resume: its `$` has no `state`, and
// another plugin's write is refused. The check that hook runs is tested here, and the kept atoms are
// left as the run wrote them, as a resume brings them back.
const ROW = {
  type: "oh-my-claudeagent:executor",
  description: "Fix the heading parser",
  model: "claude-sonnet-5-5",
  effort: "high",
  startedAt: STARTED,
  endedAt: null,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: null,
  status: "running",
  teammate: false,
  evidenceLogged: false,
};
const LANE = { prompt: "Fix it.", calls: 0, tool: { name: "Read", detail: "a.ts" }, output: "", result: "" };
const PAGE = { brief: "Fix it.", source: "messages", calls: [{ tool: "Read", summary: "a.ts", ok: null, durationMs: null }], reply: "", writtenAt: STARTED };
const NOTICE = { type: "executor", description: "Fix", status: "answer", durationMs: null, calls: 0, tokens: 0, result: "" };

test("a restored value of a kept atom passes the check only with its atom's shape", () => {
  const valid: Readonly<Record<Kept, unknown>> = { agents: { "x-1": ROW }, lanes: { "x-1": LANE }, notices: { "x-1": NOTICE }, pages: { "x-1": PAGE }, runs: ["parser"] };
  const malformed: Readonly<Record<Kept, readonly unknown[]>> = {
    agents: [{ "x-1": { ...ROW, status: "done" } }, { "x-1": { ...ROW, endedAt: "now" } }, [ROW]],
    lanes: [{ "x-1": { ...LANE, calls: "1" } }, { "x-1": { ...LANE, tool: { name: "Read" } } }],
    notices: [["x-1"], { "x-1": { ...NOTICE, status: "running" } }],
    pages: [{ "x-1": { ...PAGE, writtenAt: undefined } }, { "x-1": { ...PAGE, calls: [{ tool: "Read" }] } }, null],
    runs: [{}, "parser", [1], null],
  };
  for (const key of KEPT) {
    expect(isKeptShape(key, valid[key])).toBe(true);
    expect(isKeptShape(key, key === "runs" ? [] : {})).toBe(true);
    for (const value of malformed[key]) expect([key, isKeptShape(key, value)]).toEqual([key, false]);
  }
  expect(isKeptShape("band", { error: null, readAt: 0 })).toBe(false);
});

test("what a run writes to each kept atom passes the check, and a session.start clears none of it", async ($, on) => {
  const w = world(on, {});
  engine(on, "shape");
  const state = watch(on);
  await takeRun($, w);
  await $.agent.spawn(spawnOf(1, "Fix the heading parser", "Fix the heading parser."));
  await call($, "shape-1", { tool: "Read", file_path: "/work/src/parser.ts" });
  await step($, "shape-1");
  w.conversations.set("shape-1", [message("user", "Fix the heading parser."), message("assistant", "Fixed it.")]);
  await finish($, "shape-1", "Fixed it.");
  const before = KEPT.map((key) => state.read(key));

  await start($);

  expect(KEPT.map((key) => [key, isKeptShape(key, state.read(key))])).toEqual(KEPT.map((key) => [key, true]));
  expect(KEPT.map((key) => state.read(key))).toEqual(before);
});

test("a kept notice redraws the agent's task-notification row after a session.start", async ($, on) => {
  const w = world(on, {}, {}, { OMCA_GLYPHS: "unicode" });
  engine(on, "notice");
  on("ui.render", ($, e) => $.ui.resolve(e).Text({ children: ["engine row"] }));
  await $.agent.spawn(spawnOf(1, "Review the rounding rule", "Review it."));
  await w.clock.advance(3_000);
  await finish($, "notice-1", "Rounding at the end is right.");
  await start($);

  const mounted = await $.ui.mount({
    plugin: PLUGIN,
    surface: "terminal",
    component: "UserMessage",
    requestId: "notice-1",
    props: {
      text: 'Agent "Review the rounding rule" finished',
      origin: { kind: "task-notification" },
      isExpanded: false,
      task: { id: "notice-1", status: "completed", toolUseId: "toolu_1", durationMs: 3_000 },
    },
  });
  const drawn = (await mounted.findAll({ type: "Text" })).filter(({ props }) => props["wrap"] === "truncate-end").map(({ text }) => text);
  await mounted.unmount();
  expect(drawn[0]).toStartWith("✓ architect  Review the rounding rule");
  expect(drawn[1]).toBe("  ⎿  Rounding at the end is right.");
});

test("a kept running row whose agent the engine no longer lists reads gone from its last step after the session.start", async ($, on) => {
  const w = world(on, {});
  engine(on, "gone");
  const state = watch(on);
  await $.agent.spawn(spawnOf(1));
  await $.agent.spawn(spawnOf(2));
  await $.agent.spawn(spawnOf(3));
  w.agents = [{ id: "gone-2", description: "", type: "x", status: "running" }];
  await w.clock.advance(5_000);
  await step($, "gone-1");
  await w.clock.advance(3_600_000);

  await start($);

  expect(state.read("agents")?.["gone-1"]).toMatchObject({ status: "gone", endedAt: STARTED + 5_000 });
  expect(state.read("agents")?.["gone-3"]).toMatchObject({ status: "gone", endedAt: STARTED });
  expect(state.read("agents")?.["gone-2"]).toMatchObject({ status: "running", endedAt: null });
});

test("a finished agent's lane opens its kept page once its transcript can no longer be read", async ($, on) => {
  const w = world(on, {});
  engine(on, "page");
  const state = watch(on);
  await $.agent.spawn(spawnOf(1, "Fix the heading parser", "Fix the heading parser."));
  await call($, "page-1", { tool: "Read", file_path: "/work/src/parser.ts" });
  w.conversations.set("page-1", [message("user", "Fix the heading parser.\nSkip fenced lines."), message("assistant", "Fixed it; the parser skips fences.")]);
  await finish($, "page-1", "Fixed it; the parser skips fences.");
  const kept = state.read("pages")?.["page-1"];
  w.conversations.delete("page-1");
  await start($);
  await $.command.run(run(""));
  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  await ui.press({ key: "open-page-1" });

  const drawn = JSON.stringify(await ui.drawn());
  for (const text of ["Skip fenced lines.", "Fixed it; the parser skips fences.", "src/parser.ts", "Tool calls · 1"]) expect(drawn).toContain(text);
  expect(drawn).not.toContain("stored prompt");
  expect(state.read("pages")?.["page-1"]).toMatchObject({ brief: kept?.brief, source: "messages", calls: kept?.calls, reply: kept?.reply });
  await ui.unmount();
});

// The atoms as a new process finds them after --resume: written by an earlier one, with nothing in the module about their agents.
function restored(on: On, seed: Partial<Record<Kept, unknown>>) {
  const atoms = new Map<string, { value: unknown; version: number }>(Object.entries(seed).map(([key, value]) => [key, { value, version: 1 }]));
  on("state.get", (_$, e) => ({ value: (atoms.get(e.key) ?? { value: undefined, version: 0 }) as never }));
  on("state.set", (_$, e) => {
    const version = (atoms.get(e.key)?.version ?? 0) + 1;
    atoms.set(e.key, { value: e.value, version });
    return { value: { isSet: true, version } } as never;
  });
  return <K extends Kept>(key: K) => atoms.get(key)?.value as State[K] | undefined;
}

const DONE = { ...ROW, status: "answer", endedAt: STARTED + 9_000, inputTokens: 9_000, costUsd: 0.2 };

test("an agent continued after a resume adds to its kept tool calls and its cost", async ($, on) => {
  const w = world(on, {});
  engine(on, "again");
  const read = restored(on, { agents: { "again-1": DONE }, lanes: { "again-1": LANE }, pages: { "again-1": { ...PAGE, reply: "First answer." } } });
  await $.agent.spawn({ ...spawnOf(1), resume: { agentId: "again-1" } } as never);
  w.agents = [{ id: "again-1", description: "", type: "x", status: "running", cost: { usd: 0.05 } }];
  await call($, "again-1", { tool: "Read", file_path: "/work/b.ts" });
  await step($, "again-1");
  await finish($, "again-1", "Second answer.");

  expect(read("pages")?.["again-1"]?.calls.map(({ summary }) => summary)).toEqual(["a.ts", "b.ts"]);
  expect(read("agents")?.["again-1"]?.costUsd).toBe(0.25);
  expect(read("pages")?.["again-1"]?.reply).toBe("Second answer.");
});

test("the page being read stays when larger pages of other agents push the oldest out", { timeoutMs: 60_000 }, async ($, on) => {
  const w = world(on, {});
  engine(on, "open");
  const state = watch(on);
  await $.command.run(run(""));
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  for (let n = 1; n <= 6; n++) {
    const id = `open-${n}`;
    await $.agent.spawn(spawnOf(n, `Agent ${n}`, words(9_000)));
    w.conversations.set(id, [message("user", words(9_000)), message("assistant", words(5_000))]);
    await Promise.all(Array.from({ length: 80 }, () => call($, id, { tool: "Bash", command: words(300) })));
    await w.clock.advance(1_000);
    await finish($, id, "Done.");
    if (n === 1) await ui.press({ key: "open-open-1" });
  }
  await ui.unmount();

  const pages = Object.keys(state.read("pages") ?? {});
  expect(pages).toContain("open-1");
  expect(pages).toContain("open-6");
  expect(pages).not.toContain("open-2");
});

test("an agent continued after a mod reload adds only what it costs from then on", async ($, on) => {
  const w = world(on, {});
  engine(on, "reload");
  const read = restored(on, { agents: { "reload-1": DONE }, lanes: { "reload-1": LANE } });
  w.agents = [{ id: "reload-1", description: "", type: "x", status: "running", cost: { usd: 0.2 } }];
  await $.agent.spawn({ ...spawnOf(1), resume: { agentId: "reload-1" } } as never);
  w.agents = [{ id: "reload-1", description: "", type: "x", status: "running", cost: { usd: 0.25 } }];
  await step($, "reload-1");
  expect(read("agents")?.["reload-1"]?.costUsd).toBe(0.25);
});

test("the page being read stays while more than 20 other agents finish", async ($, on) => {
  const w = world(on, {});
  engine(on, "many");
  const state = watch(on);
  await $.command.run(run(""));
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  for (let n = 1; n <= 23; n++) {
    await $.agent.spawn(spawnOf(n));
    await w.clock.advance(1_000);
    await finish($, `many-${n}`, "Done.");
    if (n === 1) await ui.press({ key: "open-many-1" });
  }
  await ui.unmount();
  expect(Object.keys(state.read("pages") ?? {}).map((id) => Number(id.slice(5))).sort((a, b) => a - b)).toEqual([1, ...Array.from({ length: 19 }, (_, n) => n + 5)]);
});

test("a rewind keeps what each agent has done since, in a value that is written again, and brings back no agent it lacks", async () => {
  const written: unknown[] = [];
  const atom = { get: async () => ({ value: { "x-1": ROW }, version: 3 }), set: async (value: unknown) => (written.push(value), { isSet: true }) };
  const host = { agent: { list: async () => [] }, state: { agents: atom, notices: atom, runs: atom } } as never;
  await keepLive(host, "agents", { "x-1": DONE, "x-2": ROW });
  await keepLive(host, "agents", undefined);
  await keepLive(host, "notices", { "x-1": NOTICE });
  await keepLive(host, "runs", ["parser"]);
  expect(written).toEqual([{ "x-1": DONE }]);
});

test("an agent that runs on through a branch keeps the cost it had reached", async () => {
  let usd = 0;
  const host = {
    agent: { list: async () => [{ id: "branch-1", cost: { usd } }, { id: "branch-2", cost: { usd } }] },
    state: { agents: { get: async () => ({ value: { "branch-1": { ...ROW, costUsd: 0.25 }, "branch-2": DONE }, version: 1 }) } },
  } as never;
  await keepLive(host, "agents", undefined);
  usd = 0.125;
  expect(await costOf(host, "branch-1")).toBe(0.375);
  expect(await costOf(host, "branch-2")).toBe(0.125);
});
