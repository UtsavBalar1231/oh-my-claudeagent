import type { On, SessionMessage } from "claude-code";
import { type Engine, expect } from "claude-code/testing";
import type { RenderElement } from "claude-code";
import { clockOf, displayWidth } from "../../src/core/ui-kit.ts";
import { test } from "./kit.ts";
import { childrenOf, drain, isAscii, isNode, type Node, pane, rows, run, type Size, topRows, usage, focusRequests, world } from "./world.ts";

const DOCK_120: Size = { columns: 120, rows: 40, placement: "dock" };
const INLINE_80x24: Size = { columns: 80, rows: 24, placement: "inline" };
// 94 cells wide, where every key and the position fit on the keys row.
const DOCK_200: Size = { columns: 200, rows: 50, placement: "dock" };
const STARTED = Date.UTC(2026, 9, 2, 12, 0, 0);
const SECRET = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123";

const spawnOf = (n: number, description: string, prompt: string) =>
  ({
    tool_use_id: `toolu_${n}`,
    prompt,
    description,
    subagentType: "oh-my-claudeagent:executor",
    provider: { plugin: "oh-my-claudeagent", tier: "user" },
    parentModel: "claude-opus-5-5",
    background: true,
    fork: false,
  }) as const;

// Each test names its agents with its own prefix, so no module state of an earlier test is read as this one's.
function engine(on: On, prefix: string): void {
  let spawned = 0;
  on("agent.spawn", () => ({ model: "claude-sonnet-5-5", agentId: `${prefix}-${++spawned}` }));
  on("turn.step", async function* (_$, e) {
    const toolUses = [{ name: "Read", input: {} }, { name: "Bash", input: {} }];
    return { turnId: e.turnId, index: e.index, answer: "", toolUses, stopReason: "tool_use", usage: usage(1200, 300) };
  });
  on("turn.complete", (_$, e) => ({ text: e.answer }));
}

const step = ($: Engine, agentId: string) => drain($.turn.step({ turnId: `t-${agentId}`, index: 0, model: "claude-sonnet-5-5", effort: "high", messageCount: 1, agentId }));

const finish = ($: Engine, agentId: string, answer: string) =>
  $.turn.complete({ answer, durationMs: 1000, isAborted: false, turnId: `t-${agentId}`, reason: "answer", agentId, usage: usage(2000, 500) });

// The engine's types drop `agentId` from a tool call's input; its loop carries it, and so does the test engine.
const call = ($: Engine, agentId: string, input: Record<string, unknown>) => $.tool.call({ ...input, agentId } as never);

type Page = { brief: string; source: string; calls: { tool: string; summary: string; ok: boolean | null; durationMs: number | null; at?: number }[]; reply: string; writtenAt: number };

// What each atom was last set to, and every key set in order; the write still reaches the engine's own store.
function watchState(on: On): { read: (key: string) => unknown; keys: string[] } {
  const last = new Map<string, unknown>();
  const keys: string[] = [];
  on("state.set", (_$, e, next) => (last.set(e.key, e.value), keys.push(e.key), next(e)));
  return { read: (key) => last.get(key), keys };
}

// The header's mascot and its lines are one row Box, and the body's window holds its units in a clipped Box; both read as the rows they are.
function pageRows(tree: RenderElement): string[] {
  const unwrap = (child: unknown): unknown[] => {
    if (!isNode(child)) return [child];
    if (child.props?.["key"] === "page-header") return childrenOf(childrenOf(child)[1] as Node);
    if (child.props?.["key"] !== "page-body") return [child];
    return childrenOf(child).flatMap((part) => (isNode(part) && part.props?.["overflow"] === "hidden" ? childrenOf(childrenOf(part)[0] as Node) : [part]));
  };
  return rows({ type: "Box", children: topRows(tree).flatMap(unwrap) } as RenderElement);
}

// The page from its identity row down, whatever tab rows the pane draws above it.
function pageBody(tree: RenderElement): string[] {
  const all = pageRows(tree);
  return all.slice(all.findIndex((row) => /^(. )?executor /.test(row)));
}

const spread = (left: string, right: string, width = 50) => `${left}${" ".repeat(width - displayWidth(left) - displayWidth(right))}${right}`;
const heading = (name: string, tail = "", width = 50) => {
  const end = tail === "" ? "" : ` ${tail} ─`;
  return `${name} ${"─".repeat(width - name.length - 1 - end.length)}${end}`;
};
const PAGE_KEYS = "b: Back  n: Next  p: Prev  v: View  c: Copy";

const message = (role: "user" | "assistant", text: string): SessionMessage => ({ role, text, toolUses: [] });

const BRIEF = "Fix the heading parser.\nSkip fenced lines.\nRun bun test src/parser.spec.ts when done.";

// What the tools answer and what the clipboard does, set per test; the hooks beneath the plugins are registered up front.
type Doubles = { tool: (e: { tool: string }) => unknown; copied: string[]; isCopyable: boolean };

function doubles(on: On): Doubles {
  const d: Doubles = { tool: () => ({ result: {}, text: "ok" }), copied: [], isCopyable: true };
  on("tool.call", async (_$, e) => (await d.tool(e)) as never);
  on("ui.copy", (_$, e) => (d.copied.push(e.text), { value: d.isCopyable ? { isCopied: true } : { isCopied: false, reason: "no-clipboard" } }));
  return d;
}

async function runningAgent($: Engine, on: On, prefix: string) {
  const w = world(on, {});
  const state = watchState(on);
  const d = doubles(on);
  engine(on, prefix);
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "Fix the heading parser", "Fix the heading parser."));
  const id = `${prefix}-1`;
  w.agents = [{ id, description: "", type: "x", status: "running", cost: { usd: 0.0937 } }];
  w.conversations.set(id, [message("user", BRIEF), message("assistant", "Reading the parser.")]);
  const pagesOf = (): Record<string, Page> => (state.read("pages") ?? {}) as Record<string, Page>;
  return { w, id, state, pagesOf, d };
}

test("a lane's button opens the page of a running agent: who, how it stands, its trace, each call with its outcome and duration, the reply, then the brief", async ($, on) => {
  const { w, id, state, pagesOf, d } = await runningAgent($, on, "run");
  d.tool = async (e) => {
    await w.clock.advance(e.tool === "Bash" ? 2_000 : 300);
    return e.tool === "Bash" ? { result: { stdout: "boom" }, text: "boom", isError: true } : { result: { ok: true }, text: "ok" };
  };
  await step($, id);
  await call($, id, { tool: "Read", file_path: "/work/src/parser.ts" });
  await call($, id, { tool: "Bash", command: "bun test src/parser.spec.ts" });
  expect(state.keys.filter((key) => key === "pages")).toEqual([]);

  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  expect(await ui.find({ key: `open-${id}` })).toBeDefined();
  await ui.press({ key: `open-${id}` });

  expect(state.keys.filter((key) => key === "pages")).toEqual(["pages"]);
  const body = pageBody(await ui.drawn());
  expect(body.slice(0, 16)).toEqual([
    "executor  Fix the heading parser",
    "◆ running · 2s · 1.5k tokens · ~$0.09",
    `sonnet-5-5 · high · started ${clockOf(STARTED)}`,
    `${"▂".repeat(6)}${"█".repeat(34)}`,
    " ",
    heading("Reply"),
    "Reading the parser.",
    " ",
    heading("Activity", "2 calls"),
    spread("✓ Read    src/parser.ts", "300ms"),
    spread("✗ Bash    bun test src/parser.spec.ts", "2s"),
    " ",
    heading("Brief"),
    "Fix the heading parser.",
    "Skip fenced lines.",
    "Run bun test src/parser.spec.ts when done.",
  ]);
  expect(body.slice(16, -1).filter((row) => row !== " ")).toEqual([]);
  expect(body.at(-1)).toBe(PAGE_KEYS);
  expect(pagesOf()[id]?.calls).toEqual([
    { tool: "Read", summary: "src/parser.ts", ok: true, durationMs: 300, at: STARTED },
    { tool: "Bash", summary: "bun test src/parser.spec.ts", ok: false, durationMs: 2_000, at: STARTED + 300 },
  ]);
  await ui.unmount();
});

test("a finished agent's page is kept at its turn.complete from its transcript, and is there before anyone opens it", async ($, on) => {
  const { w, id, pagesOf } = await runningAgent($, on, "done");
  w.conversations.set(id, [message("user", BRIEF), message("assistant", "Looking."), message("assistant", ""), message("assistant", "Fixed it; the parser skips fences.")]);
  expect(pagesOf()).toEqual({});

  await w.clock.advance(65_000);
  await finish($, id, "Fixed it; the parser skips fences.");

  expect(pagesOf()[id]).toEqual({ brief: BRIEF, source: "messages", calls: [], reply: "Fixed it; the parser skips fences.", writtenAt: STARTED + 65_000 });
  w.agents = [];
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  await ui.press({ key: `open-${id}` });
  const body = pageBody(await ui.drawn());
  expect(body.slice(0, 3)).toEqual([
    "executor  Fix the heading parser",
    "✓ done · 1m05s · 2.5k tokens · ~$0.09",
    `sonnet-5-5 · started ${clockOf(STARTED)} · ended ${clockOf(STARTED + 65_000)}`,
  ]);
  expect(body.slice(5, 11)).toEqual([heading("Reply"), "Fixed it; the parser skips fences.", " ", heading("Activity", "0 calls"), "No tool calls yet.", " "]);
  await ui.unmount();
});

test("a finished agent whose transcript is denied keeps its page from the stored prompt, and says it is as first sent", async ($, on) => {
  const { w, id, pagesOf } = await runningAgent($, on, "deny");
  w.conversations.delete(id);

  await finish($, id, "Fixed it.\nTests pass.");

  expect(pagesOf()[id]).toEqual({ brief: "Fix the heading parser.", source: "prompt", calls: [], reply: "Fixed it.", writtenAt: STARTED });
  w.agents = [];
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  await ui.press({ key: `open-${id}` });
  const body = pageBody(await ui.drawn());
  expect(body.slice(5, 13)).toEqual([
    heading("Reply"),
    "Fixed it.",
    " ",
    heading("Activity", "0 calls"),
    "No tool calls yet.",
    " ",
    heading("Brief", "as first sent"),
    "Fix the heading parser.",
  ]);
  await ui.unmount();
});

test("an agent that ended without a word says so, and one with no prompt on record says none was", async ($, on) => {
  const w = world(on, {});
  doubles(on);
  engine(on, "mute");
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "Fix the heading parser", ""));
  w.agents = [{ id: "mute-1", description: "", type: "x", status: "running" }];
  const open = await $.ui.mount(pane("terminal", DOCK_120));
  await open.press({ key: "open-mute-1" });
  const running = pageBody(await open.drawn());
  expect(running).not.toContain(heading("Reply"));
  expect(running).toContain("None was recorded.");
  await open.press({ key: "b" });
  await open.unmount();

  await finish($, "mute-1", "");
  w.agents = [];
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  await ui.press({ key: "open-mute-1" });
  expect(pageBody(await ui.drawn()).slice(5, 7)).toEqual([heading("Reply"), "It ended without a reply."]);
  await ui.unmount();
});

test("a call under way is listed last with its running mark and time, and once it ends it is recorded with its start", async ($, on) => {
  const { w, id, d, pagesOf } = await runningAgent($, on, "live");
  await call($, id, { tool: "Read", file_path: "/work/a.ts" });
  const hold = held(d);
  const pending = call($, id, { tool: "Bash", command: "just test" });
  while (hold.reached() < 1) await w.clock.advance(1);
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  await ui.press({ key: `open-${id}` });
  await w.clock.advance(5_000);
  const calls = async () => pageBody(await ui.drawn()).filter((row) => /^\S (Read|Bash) /.test(row));

  expect(await calls()).toEqual([spread("✓ Read    a.ts", "0ms"), spread("● Bash    just test", "5s")]);
  await ui.press({ key: "c" });
  expect(pagesOf()[id]?.calls.map((one) => one.tool)).toEqual(["Read"]);

  hold.gates[0]?.();
  await pending;
  await ui.redraw();
  expect(await calls()).toEqual([spread("✓ Read    a.ts", "0ms"), spread("✓ Bash    just test", "5s")]);
  await finish($, id, "Done.");
  expect(pagesOf()[id]?.calls.map((one) => [one.tool, one.at])).toEqual([["Read", STARTED], ["Bash", STARTED]]);
  await ui.unmount();
});

test("two agents' parallel tool calls each land on their own agent", async ($, on) => {
  const w = world(on, {});
  const state = watchState(on);
  const d = doubles(on);
  engine(on, "par");
  d.tool = async (e) => {
    await w.clock.advance(e.tool === "Read" ? 500 : 100);
    return { result: {}, text: "ok" };
  };
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "First", "First."));
  await $.agent.spawn(spawnOf(2, "Second", "Second."));
  w.agents = ["par-1", "par-2"].map((id) => ({ id, description: "", type: "x", status: "running" }));

  await Promise.all([
    call($, "par-1", { tool: "Read", file_path: "/work/a.ts" }),
    call($, "par-2", { tool: "Grep", pattern: "heading" }),
    call($, "par-1", { tool: "Glob", pattern: "src/**/*.ts" }),
    call($, "par-2", { tool: "Bash", command: "just test" }),
  ]);
  await finish($, "par-1", "One.");
  await finish($, "par-2", "Two.");

  const pages = (state.read("pages") ?? {}) as Record<string, Page>;
  expect(pages["par-1"]?.calls.map((one) => [one.tool, one.summary]).sort()).toEqual([["Glob", "src/**/*.ts"], ["Read", "a.ts"]]);
  expect(pages["par-2"]?.calls.map((one) => [one.tool, one.summary]).sort()).toEqual([["Bash", "just test"], ["Grep", "heading"]]);
});

test("a main-loop tool call passes through unchanged and leaves no trace", async ($, on) => {
  const { w, id, pagesOf, d } = await runningAgent($, on, "main");
  const seen: unknown[] = [];
  const answer = { result: { content: "x" }, text: "x" };
  d.tool = (e) => (seen.push(e), answer);

  const result = await $.tool.call({ tool: "Read", file_path: "/work/src/parser.ts" });

  expect(result).toEqual(answer);
  expect(seen).toHaveLength(1);
  expect(seen[0]).toMatchObject({ tool: "Read", file_path: "/work/src/parser.ts" });
  expect(seen[0]).not.toHaveProperty("agentId");
  await finish($, id, "Done.");
  expect(pagesOf()[id]?.calls).toEqual([]);
  expect(w.logs.filter((line) => line.startsWith("agentsTracker"))).toEqual([]);
});

test("a secret in the brief, a call or the reply is masked before the page is stored, drawn or copied", async ($, on) => {
  const { w, id, pagesOf, d } = await runningAgent($, on, "mask");
  w.conversations.set(id, [message("user", `Rotate ${SECRET} now.`), message("assistant", `Rotated; the old key was ${SECRET}.`)]);
  await call($, id, { tool: "Bash", command: `curl -H "x-api-key: ${SECRET}" https://example.test` });
  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  await ui.press({ key: `open-${id}` });
  await ui.press({ key: "c" });

  expect(d.copied).toEqual(["Rotate ‹masked› now."]);
  const stored = JSON.stringify(pagesOf());
  const drawn = JSON.stringify(await ui.drawn());
  for (const text of [stored, drawn, ...d.copied]) {
    expect(text).not.toContain("sk-ant");
    expect(text).not.toContain("abcdefghij");
  }
  expect(drawn).toContain("Rotate ‹masked› now.");
  await ui.unmount();
});

test("b returns to the lanes, and the lane's button opens the page again", async ($, on) => {
  const { id, state } = await runningAgent($, on, "back");
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  await ui.press({ key: `open-${id}` });
  expect(rows(await ui.drawn()).some((row) => row.startsWith("b: Back"))).toBe(true);

  await ui.press({ key: "b" });
  const lanes = rows(await ui.drawn());
  expect(lanes.some((row) => row.startsWith("b: Back"))).toBe(false);
  expect(lanes.at(-1)).toStartWith("v: Transcript");
  expect(await ui.find({ key: `open-${id}` })).toBeDefined();
  expect(state.read("agentPage")).toEqual({ id: null });
  await ui.unmount();
});

test("c copies the brief and says so in a toast, and says when the copy failed", async ($, on) => {
  const { w, id, d } = await runningAgent($, on, "copy");
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  await ui.press({ key: `open-${id}` });

  await ui.press({ key: "c" });
  d.isCopyable = false;
  await ui.press({ key: "c" });

  expect(d.copied).toEqual([BRIEF, BRIEF]);
  expect(w.toasts).toEqual(["Copied the brief", "Could not copy the brief: no-clipboard"]);
  await ui.unmount();
});

function viewing(agentId: string) {
  const base = pane("terminal", DOCK_120);
  return { ...base, props: { ...base.props, view: { agentId } } } as never;
}

// A hook that answers ui.view as the engine would, and records what each press asked for.
function viewer(on: On, answer: { deny?: string } = {}): { asked: unknown[] } {
  const asked: unknown[] = [];
  on("ui.view", (_$, e) => (asked.push(e), { value: answer }));
  return { asked };
}

test("n and p walk the lanes' pages, each dim and doing nothing at its end of the list", async ($, on) => {
  const w = world(on, {});
  doubles(on);
  engine(on, "walk");
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "First task", "First."));
  await $.agent.spawn(spawnOf(2, "Second task", "Second."));
  w.agents = ["walk-1", "walk-2"].map((id) => ({ id, description: "", type: "x", status: "running" }));
  const ui = await $.ui.mount(pane("terminal", DOCK_200));
  await ui.press({ key: "open-walk-1" });
  const shown = async () => {
    const body = pageBody(await ui.drawn());
    const dim = await Promise.all(["n", "p"].map(async (key) => (await ui.find({ key }))?.props["dimColor"] === true));
    return [body[0], body.at(-1)?.split(" ").slice(-3).join(" "), ...dim];
  };
  const first = ["executor  First task", "1 of 2", false, true];
  const second = ["executor  Second task", "2 of 2", true, false];

  expect(await shown()).toEqual(first);
  await ui.press({ key: "p" });
  expect(await shown()).toEqual(first);
  await ui.press({ key: "n" });
  expect(await shown()).toEqual(second);
  await ui.press({ key: "n" });
  expect(await shown()).toEqual(second);
  await ui.press({ key: "p" });
  expect(await shown()).toEqual(first);
  await ui.unmount();
});

test("v puts the agent's transcript in the main view, and reads Back to main while that agent is in view", async ($, on) => {
  const { asked } = viewer(on);
  const { id } = await runningAgent($, on, "view");
  const ui = await $.ui.mount(pane("terminal", DOCK_200));
  await ui.press({ key: `open-${id}` });
  expect(pageRows(await ui.drawn()).at(-1)).toBe(spread("b: Back  n: Next  p: Previous  v: Transcript  c: Copy brief  r: Reload", "1 of 1", 94));

  await ui.press({ key: "v" });
  expect(asked).toEqual([{ agentId: id }]);
  await ui.unmount();

  const base = pane("terminal", DOCK_200);
  const inView = await $.ui.mount({ ...base, props: { ...base.props, view: { agentId: id } } } as never);
  expect(pageRows(await inView.drawn()).at(-1)).toContain("v: Back to main");
  await inView.press({ key: "v" });
  expect(asked).toEqual([{ agentId: id }, {}]);
  await inView.unmount();
});

test("on a narrower pane the key is View, or Main for the agent in view", async ($, on) => {
  const { id } = await runningAgent($, on, "short-keys");
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  await ui.press({ key: `open-${id}` });
  expect(pageRows(await ui.drawn()).at(-1)).toBe(PAGE_KEYS);
  await ui.unmount();

  const inView = await $.ui.mount(viewing(id));
  expect(pageRows(await inView.drawn()).at(-1)).toBe(PAGE_KEYS.replace("v: View", "v: Main"));
  await inView.unmount();
});

test("a transcript in view that is another agent's leaves the key reading Transcript", async ($, on) => {
  const { id } = await runningAgent($, on, "other");
  const ui = await $.ui.mount(viewing("someone-else"));
  await ui.press({ key: `open-${id}` });
  expect(pageRows(await ui.drawn()).at(-1)).toBe(PAGE_KEYS);
  await ui.unmount();
});

test("a denied switch says why in a toast", async ($, on) => {
  const { asked } = viewer(on, { deny: "no agent holds that id" });
  const { w, id } = await runningAgent($, on, "denied");
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  await ui.press({ key: `open-${id}` });

  await ui.press({ key: "v" });

  expect(asked).toEqual([{ agentId: id }]);
  expect(w.toasts).toEqual(["Could not switch the view: no agent holds that id"]);
  await ui.unmount();
});

test("r reads the transcript again and keeps the recorded calls, which the page lists as they happen", async ($, on) => {
  const { w, id, pagesOf } = await runningAgent($, on, "reload");
  const ui = await $.ui.mount(pane("terminal", DOCK_200));
  await ui.press({ key: `open-${id}` });
  expect(pageRows(await ui.drawn())).toContain("No tool calls yet.");

  w.conversations.set(id, [message("user", BRIEF), message("assistant", "Now reading the lexer.")]);
  await call($, id, { tool: "Read", file_path: "/work/src/lexer.ts" });
  expect(pagesOf()[id]?.calls).toEqual([]);
  expect(pageRows(await ui.drawn())).toContain("Reading the parser.");
  await ui.press({ key: "r" });

  const drawn = pageRows(await ui.drawn());
  expect(pagesOf()[id]?.calls.map((one) => one.summary)).toEqual(["src/lexer.ts"]);
  expect(drawn).toContain(spread("✓ Read    src/lexer.ts", "0ms", 94));
  expect(drawn).toContain("Now reading the lexer.");
  await ui.unmount();
});

test("a page keeps at most 8 KiB of brief, 4 KiB of reply and the newest 120 calls, and pages for the newest 20 agents", async ($, on) => {
  const { w, id, pagesOf } = await runningAgent($, on, "caps");
  w.conversations.set(id, [message("user", "b".repeat(10_000)), message("assistant", "r".repeat(6_000))]);
  for (let n = 1; n <= 130; n++) await call($, id, { tool: "Read", file_path: `/work/f${n}.ts` });

  await finish($, id, "Done.");

  const page = pagesOf()[id];
  expect([page?.brief.length, page?.reply.length, page?.calls.length]).toEqual([8192, 4096, 120]);
  expect([page?.calls[0]?.summary, page?.calls.at(-1)?.summary]).toEqual(["f11.ts", "f130.ts"]);

  for (let n = 2; n <= 22; n++) {
    await $.agent.spawn(spawnOf(n, `Agent ${n}`, `Agent ${n}.`));
    await w.clock.advance(1_000);
    await finish($, `caps-${n}`, "Done.");
  }
  const kept = Object.keys(pagesOf()).sort();
  expect(kept).toHaveLength(20);
  expect(kept).not.toContain(id);
  expect(kept).not.toContain("caps-2");
  expect(kept).toContain("caps-22");
});

test("past 20 agents the calls of the agent that called least recently are dropped, not those of the first to call", async ($, on) => {
  const { id, pagesOf } = await runningAgent($, on, "recent");
  await call($, id, { tool: "Read", file_path: "/work/first.ts" });
  for (let n = 1; n <= 19; n++) await call($, `recent-other-${n}`, { tool: "Read", file_path: `/work/o${n}.ts` });
  await call($, id, { tool: "Read", file_path: "/work/again.ts" });
  await call($, "recent-other-20", { tool: "Read", file_path: "/work/o20.ts" });

  await finish($, id, "Done.");
  await finish($, "recent-other-1", "Done.");

  expect(pagesOf()[id]?.calls.map((one) => one.summary)).toEqual(["first.ts", "again.ts"]);
  expect(pagesOf()["recent-other-1"]?.calls).toEqual([]);
});

// A call's duration is null once its start was dropped, which is how the bound on the starts shows.
function held(d: Doubles): { gates: (() => void)[]; reached: () => number } {
  const gates: (() => void)[] = [];
  let reached = 0;
  d.tool = async () => {
    const n = reached++;
    await new Promise<void>((resolve) => (gates[n] = resolve));
    return { result: {}, text: "ok" };
  };
  return { gates, reached: () => reached };
}

test("of calls still in flight only the newest 500 starts are kept, so the oldest read no duration", async ($, on) => {
  const { w, id, d, pagesOf } = await runningAgent($, on, "pending");
  const hold = held(d);

  const calls = Array.from({ length: 520 }, (_, n) => call($, id, { tool: "Read", file_path: `/work/f${n}.ts` }));
  while (hold.reached() < 520) await w.clock.advance(1);
  for (const release of hold.gates.slice(20)) release();
  for (const release of hold.gates.slice(0, 20)) release();
  await Promise.all(calls);
  await finish($, id, "Done.");

  const durations = pagesOf()[id]?.calls.map((one) => one.durationMs);
  expect(durations).toHaveLength(120);
  expect(durations?.slice(0, 100).every((ms) => ms !== null)).toBe(true);
  expect(durations?.slice(100).every((ms) => ms === null)).toBe(true);
});

test("the agent's turn.complete drops the starts of calls still in flight", async ($, on) => {
  const { w, id, d, pagesOf } = await runningAgent($, on, "clear");
  const hold = held(d);

  const pending = call($, id, { tool: "Read", file_path: "/work/a.ts" });
  while (hold.reached() < 1) await w.clock.advance(1);
  await finish($, id, "Done.");
  hold.gates[0]?.();
  await pending;
  await finish($, id, "Done again.");

  expect(pagesOf()[id]?.calls).toEqual([{ tool: "Read", summary: "a.ts", ok: true, durationMs: null }]);
});

const CUE = "↓ more · wheel to scroll";

test("on a short pane the header is who and how it stands, its keys last and a cue for what is below, and the focus is put on Back", async ($, on) => {
  const { w, id } = await runningAgent($, on, "short");
  const ui = await $.ui.mount(pane("terminal", INLINE_80x24));

  await ui.press({ key: `open-${id}` });
  await w.clock.advance(10);

  const body = pageBody(await ui.drawn()).map((row) => row.trimEnd());
  expect(body.slice(0, 3)).toEqual(["◆ executor  Fix the heading parser", "◆ running · 0s", heading("Reply", "", 72)]);
  expect(body.slice(-3)).toEqual([CUE, "b: Back  n: Next  p: Prev  v: View  c: Copy  r: Reload            1 of 1", ""]);
  expect(await ui.find({ type: "Image" })).toBeUndefined();
  expect(focusRequests(w.logs)).toEqual(["b"]);
  await ui.unmount();
});

test("beside the mascot the header lists the model, its effort, the start and a trace the text's width", async ($, on) => {
  const { id } = await runningAgent($, on, "facts");
  await step($, id);
  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  await ui.press({ key: `open-${id}` });

  expect(pageBody(await ui.drawn()).slice(2, 4)).toEqual([`sonnet-5-5 · high · started ${clockOf(STARTED)}`, `▁${" ".repeat(39)}`]);
  const header = (await ui.find({ key: "page-header" })) as unknown as Node;
  const [mascot] = childrenOf(header) as Node[];
  expect([mascot?.props?.["width"], (childrenOf(mascot as Node)[0] as Node).type]).toEqual([8, "Image"]);
  await ui.unmount();
});

test("an agent with no recorded model has only its start on the facts row", async ($, on) => {
  const w = world(on, {});
  doubles(on);
  on("agent.spawn", () => ({ model: "", agentId: "bare-1" }));
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "Fix the heading parser", "Fix the heading parser."));
  w.agents = [{ id: "bare-1", description: "", type: "x", status: "running" }];
  w.conversations.set("bare-1", [message("user", BRIEF), message("assistant", "Reading the parser.")]);
  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  await ui.press({ key: "open-bare-1" });

  expect(pageBody(await ui.drawn())[2]).toBe(`started ${clockOf(STARTED)}`);
  await ui.unmount();
});

test("OMCA_GLYPHS=ascii gives the header's four rows with the agent's glyph in place of the mascot, all in ASCII", async ($, on) => {
  const w = world(on, {}, {}, { OMCA_GLYPHS: "ascii" });
  doubles(on);
  engine(on, "plain");
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "Fix the heading parser", "Fix it."));
  w.agents = [{ id: "plain-1", description: "", type: "x", status: "running" }];
  await call($, "plain-1", { tool: "Read", file_path: "/work/a.ts" });
  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  await ui.press({ key: "open-plain-1" });

  const body = pageBody(await ui.drawn());
  expect(body.slice(0, 4)).toEqual(["@ executor  Fix the heading parser", "@ running - 0s", `sonnet-5-5 - started ${clockOf(STARTED)}`, `.${" ".repeat(49)}`]);
  expect(await ui.find({ type: "Image" })).toBeUndefined();
  expect(body.filter((row) => !isAscii(row))).toEqual([]);
  await ui.unmount();
});

test("a screen reader's header says the calls in words in place of the trace, with no mascot", async ($, on) => {
  const w = world(on, {});
  doubles(on);
  engine(on, "aloud");
  on("session.info", () => ({ value: { transcriptPath: "", isScreenReader: true } as never }));
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "Fix the heading parser", "Fix it."));
  w.agents = [{ id: "aloud-1", description: "", type: "x", status: "running" }];
  await call($, "aloud-1", { tool: "Edit", file_path: "/work/a.ts" });
  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  await ui.press({ key: "open-aloud-1" });

  expect(pageBody(await ui.drawn())[3]).toBe("1 edit");
  expect(await ui.find({ type: "Image" })).toBeUndefined();
  await ui.unmount();
});

test("at every width no row of the page is wider than the pane", async ($, on) => {
  const { id } = await runningAgent($, on, "narrow");
  await step($, id);
  await call($, id, { tool: "Bash", command: "bun test ".repeat(40) });
  const base = pane("terminal", DOCK_120);
  const sized = (columns: number) => ({ ...base, props: { ...base.props, bodyColumns: columns } });
  const open = await $.ui.mount(base);
  await open.press({ key: `open-${id}` });
  await open.unmount();

  for (const columns of [24, 33, 40, 54, 76, 117, 196]) {
    const ui = await $.ui.mount(sized(columns));
    const body = pageBody(await ui.drawn());
    expect(body.length).toBeGreaterThan(3);
    // The pane's usable cells less the gutter.
    expect(body.filter((row) => displayWidth(row) > columns - 4)).toEqual([]);
    await ui.unmount();
  }
});
