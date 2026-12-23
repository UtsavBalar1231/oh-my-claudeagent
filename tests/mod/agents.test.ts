import type { On, RenderElement, TurnStepToolUse } from "claude-code";
import { type Engine, expect } from "claude-code/testing";
import { displayWidth } from "../../src/core/ui-kit.ts";
import { test } from "./kit.ts";
import { childrenOf, drain, focusRequests, isAscii, isNode, type Node, nodeByKey, pane, run, type Size, textOf, usage, world } from "./world.ts";

// The terminal body is the rows less 4: of 36 rows of body the tab gets 33, and under 20 the tab bar has no line.
const DOCK_120: Size = { columns: 120, rows: 40, placement: "dock" };
// A body of 12 rows: a row too short for three relaxed lanes.
const DOCK_COMPACT: Size = { columns: 120, rows: 16, placement: "dock" };
const INLINE_80: Size = { columns: 80, rows: 40, placement: "inline" };
const INLINE_200: Size = { columns: 200, rows: 50, placement: "inline" };
const DOCK_200: Size = { columns: 200, rows: 50, placement: "dock" };
const dockOf = (rows: number): Size => ({ columns: 120, rows, placement: "dock" });
// The pane at DOCK_120 is 50 cells wide, and a lane's text stands right of its 6-cell mascot and a gutter.
const WIDTH = 50;
const TEXT = 43;

const SECRET = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123";

const spawnOf = (n: number, type: string, description: string, prompt: string) =>
  ({
    tool_use_id: `toolu_${n}`,
    prompt,
    description,
    subagentType: `oh-my-claudeagent:${type}`,
    provider: { plugin: "oh-my-claudeagent", tier: "user" },
    parentModel: "claude-opus-5-5",
    background: true,
    fork: false,
  }) as const;

type Step = { uses: TurnStepToolUse[]; answer?: string };

// Each agent's steps by index; an agent id is `a-<n>` in spawn order. A tool call naming `slow` stays
// under way until `release`, and one naming `broken` answers with an error.
function engine(on: On, steps: Readonly<Record<string, readonly Step[]>> = {}): { release: () => void } {
  let spawned = 0;
  const gates: (() => void)[] = [];
  on("agent.spawn", (_$, e) => ({ model: "claude-sonnet-5-5", agentId: e.resume?.agentId ?? `a-${++spawned}` }));
  on("turn.step", async function* (_$, e) {
    const step = steps[e.agentId ?? ""]?.[e.index] ?? { uses: [] };
    return {
      turnId: e.turnId,
      index: e.index,
      answer: step.answer ?? "",
      toolUses: step.uses,
      stopReason: step.uses.length > 0 ? "tool_use" : "end_turn",
      usage: usage(1200, 300),
    };
  });
  on("turn.complete", (_$, e) => ({ text: e.answer }));
  on("tool.call", async (_$, e) => {
    const input = JSON.stringify(e);
    if (input.includes("slow")) await new Promise<void>((resolve) => gates.push(resolve));
    return (input.includes("broken") ? { result: {}, text: "boom", isError: true } : { result: {}, text: "ok" }) as never;
  });
  return { release: () => gates.splice(0).forEach((open) => open()) };
}

// The engine's types drop `agentId` from a tool call's input; its loop carries it, and so does the test engine.
const call = ($: Engine, agentId: string, input: Record<string, unknown>) => $.tool.call({ ...input, agentId } as never);
const bash = ($: Engine, agentId: string, command: string) => call($, agentId, { tool: "Bash", command });
const read = ($: Engine, agentId: string, file: string) => call($, agentId, { tool: "Read", file_path: `/work/${file}` });
const edit = ($: Engine, agentId: string, file: string) => call($, agentId, { tool: "Edit", file_path: `/work/${file}` });

async function stepAll($: Engine, agentId: string, count: number): Promise<void> {
  for (let index = 0; index < count; index++) {
    const stream = $.turn.step({ turnId: `t-${agentId}`, index, model: "claude-sonnet-5-5", effort: "high", messageCount: 1, agentId });
    await drain(stream);
  }
}

const finish = ($: Engine, agentId: string, answer: string, reason: "answer" | "aborted" | "error" | "refusal" = "answer") => {
  const turn = { answer, durationMs: 1000, isAborted: reason === "aborted", turnId: `t-${agentId}`, agentId, usage: usage(2000, 500) };
  return $.turn.complete(reason === "refusal" ? { ...turn, reason, refusal: { category: null, explanation: null } } : { ...turn, reason });
};

const running = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `a-${i + 1}`, description: "", type: "x", status: "running" as const }));

const spread = (left: string, right: string, width: number) => `${left}${" ".repeat(width - displayWidth(left) - displayWidth(right))}${right}`;
const rule = (cells: number) => "─".repeat(cells);
const keysRow = (status: string, width = WIDTH) => `v: Transcript  ${status.padStart(width - "v: Transcript  ".length)}`;

/** The first element under `element` whose key starts with `prefix`. */
function keyed(element: unknown, prefix: string): Node | undefined {
  if (!isNode(element)) return undefined;
  if (String(element.props?.["key"]).startsWith(prefix)) return element;
  return childrenOf(element).reduce<Node | undefined>((found, child) => found ?? keyed(child, prefix), undefined);
}

/** A lane's text rows, without its mascot. */
const card = (tree: unknown, id: string): string[] => childrenOf(nodeByKey(tree, `cells-open-${id}`) as Node).map(textOf);

/** The tab's rows under the tab bar and its line, each lane as its text rows. */
function body(tree: RenderElement): string[] {
  const top = isNode(tree) ? childrenOf(tree) : [];
  const chrome = /^[━=]/.test(textOf(top[1])) ? 3 : 1;
  return top.slice(chrome).flatMap((child) => {
    const cells = keyed(child, "cells-open-");
    return cells === undefined ? [textOf(child)] : childrenOf(cells).map(textOf);
  });
}

const styled = (line: unknown): [string, unknown, unknown][] =>
  isNode(line) ? (childrenOf(line) as Node[]).map((piece) => [textOf(piece), piece.props?.["color"], piece.props?.["weight"]]) : [];

// The last value each atom was set to; the write still reaches the engine's own store.
function watchState(on: On): (key: string) => unknown {
  const last = new Map<string, unknown>();
  on("state.set", (_$, e, next) => (last.set(e.key, e.value), next(e)));
  return (key) => last.get(key);
}

const spoken = (on: On) => on("session.info", () => ({ value: { transcriptPath: "", isScreenReader: true } as never }));

// An executor that read a file 10s in and has run a command since 30s, and an explorer with nothing to show, a minute after both began.
async function twoAtWork($: Engine, on: On, env: Readonly<Record<string, string>> = {}) {
  const w = world(on, {}, {}, env);
  const e = engine(on, { "a-1": [{ uses: [{ name: "Read", input: {} }, { name: "Bash", input: {} }] }] });
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "executor", "Fix the heading parser", "Fix it."));
  await $.agent.spawn(spawnOf(2, "explorer", "Map the router callers", "Map them."));
  w.agents = [
    { id: "a-1", description: "", type: "x", status: "running", cost: { usd: 0.0371 } },
    { id: "a-2", description: "", type: "x", status: "running" },
  ];
  await stepAll($, "a-1", 1);
  await w.clock.advance(10_000);
  await read($, "a-1", "src/parser.ts");
  await w.clock.advance(20_000);
  const held = bash($, "a-1", "bun test slow.spec.ts");
  await w.clock.advance(30_000);
  const release = async () => {
    e.release();
    await held;
  };
  return { w, release };
}

test("each agent at work takes a lane beside its mascot: who, its cost and time, its trace and what it does now, over one axis, a legend and the current agent's calls", async ($, on) => {
  const { release } = await twoAtWork($, on);
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  const tree = await ui.drawn();

  const rows = body(tree);
  expect(rows.slice(0, 14)).toEqual([
    "executor  Fix the heading p…  ~$0.04  1m00s",
    `▁▁▁▁▁▁▁▂▁▁▁▁▁▁▁▁▁▁▁▁▁${"▆".repeat(22)}`,
    spread("running bun test slow.spec.ts", "30s", TEXT),
    " ",
    spread("explorer  Map the router callers", "1m00s", TEXT),
    "▁".repeat(TEXT),
    "starting".padEnd(TEXT),
    " ",
    `       0s ${rule(18)} 30s ${rule(13)} now`,
    "       ▂ reads   ▄ edits   ▆ ran   █ failed",
    " ",
    `executor ${rule(11)} sonnet-5-5 · high · 2 calls ─`,
    spread("✓ Read    src/parser.ts", "0ms", WIDTH),
    spread("● Bash    bun test slow.spec.ts", "30s", WIDTH),
  ]);
  expect(rows).toHaveLength(33);
  expect(rows.slice(14, -1).filter((row) => row !== " ")).toEqual([]);
  expect(rows.at(-1)).toBe(keysRow("2 working · 1.5k tokens · ~$0.04"));
  const lane = nodeByKey(tree, "agent-a-1") as Node;
  const [mascot] = childrenOf(lane) as Node[];
  expect([mascot?.props?.["width"], (childrenOf(mascot as Node) as Node[]).map((picture) => [picture.type, picture.props?.["key"]])]).toEqual([6, [["Image", "mascot-a-1"]]]);
  await ui.unmount();
  await release();
});

test("a lane colors its name, its trace and its verb, mutes its cost and times, and is one Button that takes the ring", async ($, on) => {
  const { release } = await twoAtWork($, on);
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  const tree = await ui.drawn();
  const [who, did, now] = childrenOf(nodeByKey(tree, "cells-open-a-1") as Node);

  expect(styled(who)).toEqual([
    ["executor", "text", "semibold"],
    ["  ", undefined, undefined],
    ["Fix the heading p…", undefined, undefined],
    ["  ", undefined, undefined],
    ["~$0.04", "inactive", undefined],
    ["  ", undefined, undefined],
    ["1m00s", undefined, undefined],
  ]);
  expect(styled(did)).toEqual([
    ["▁▁▁▁▁▁▁", "subtle", undefined],
    ["▂", "ide", undefined],
    ["▁".repeat(13), "subtle", undefined],
    ["▆".repeat(22), "claude", undefined],
  ]);
  expect(styled(now).filter(([text]) => text.trim() !== "")).toEqual([
    ["running", "claude", undefined],
    [" bun test slow.spec.ts", undefined, undefined],
    ["30s", "inactive", undefined],
  ]);
  const head = await ui.find({ key: "open-a-1" });
  expect([head?.type, head?.props["label"], head?.props["plain"], head?.props["autoFocus"]]).toEqual(["Button", "executor: Fix the heading parser", true, true]);
  expect((await ui.find({ key: "open-a-2" }))?.props["autoFocus"]).toBeUndefined();
  await ui.unmount();
  await release();
});

test("an open lane says what its agent does: reading, editing or running, thinking or starting, quiet after two minutes with no call, waiting and idle", async ($, on) => {
  const w = world(on, {});
  const e = engine(on);
  await $.command.run(run(""));
  for (let n = 1; n <= 8; n++) await $.agent.spawn({ ...spawnOf(n, "executor", `Task ${n}`, `Task ${n}.`), ...(n === 7 ? { isTeammate: true } : {}) });
  const status = ["running", "running", "running", "running", "running", "waiting", "idle", "pending"] as const;
  w.agents = status.map((each, n) => ({ id: `a-${n + 1}`, description: "", type: "x", status: each }));
  const held = [read($, "a-1", "slow/a.ts"), edit($, "a-2", "slow/b.ts"), bash($, "a-3", "just test slow")];
  await read($, "a-5", "c.ts");
  await finish($, "a-7", "Turn one.");
  await w.clock.advance(2000);
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  const doing = async () => {
    const tree = await ui.drawn();
    return Array.from({ length: 8 }, (_, n) => card(tree, `a-${n + 1}`)[2]?.trimEnd());
  };
  const at = (time: string) => [spread("reading slow/a.ts", time, TEXT), spread("editing slow/b.ts", time, TEXT), spread("running just test slow", time, TEXT)];
  const still = ["waiting for work it started", "idle until it gets a message", "starting"];

  expect(await doing()).toEqual([...at("2s"), "starting", "thinking", ...still]);
  await w.clock.advance(117_000);
  expect(await doing()).toEqual([...at("1m59s"), "starting", "thinking", ...still]);
  await w.clock.advance(1000);
  expect(await doing()).toEqual([...at("2m00s"), "quiet for 2m00s", "quiet for 2m00s", ...still]);
  const quiet = childrenOf(nodeByKey(await ui.drawn(), "cells-open-a-4") as Node)[2];
  expect(styled(quiet)[0]).toEqual(["quiet for 2m00s", "warning", undefined]);
  await ui.unmount();
  e.release();
  await Promise.all(held);
});

test("an ended lane says how it ended, newest first, and with none running the axis ends at the last of them", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  for (let n = 1; n <= 5; n++) await $.agent.spawn(spawnOf(n, "executor", `Task ${n}`, `Task ${n}.`));
  w.agents = running(5);
  const endings = [
    ["\nFixed the **parser**.\nRan the tests.", "answer"],
    ["", "aborted"],
    ["It broke.", "error"],
    ["Cannot help.", "refusal"],
  ] as const;
  for (const [n, [answer, reason]] of endings.entries()) {
    await w.clock.advance(1000);
    await finish($, `a-${n + 1}`, answer, reason);
  }
  w.agents = [];
  await w.clock.advance(2000);
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  const tree = await ui.drawn();

  const rows = body(tree);
  expect(rows.slice(0, 19).filter((_, n) => n % 4 !== 1).map((row) => row.trimEnd())).toEqual([
    spread("executor  Task 4", "4s", TEXT), "! refused · Cannot help.", "",
    spread("executor  Task 3", "3s", TEXT), "✗ failed · It broke.", "",
    spread("executor  Task 2", "2s", TEXT), "! stopped", "",
    spread("executor  Task 1", "1s", TEXT), "✓ Fixed the parser.", "",
    spread("executor  Task 5", "0s", TEXT), "○ ended",
  ]);
  expect(rows[20]).not.toContain("now");
  expect(rows[20]).toContain(" 0s ─");
  expect(rows.at(-1)).toBe(keysRow("5 finished · 10.0k tokens"));
  await ui.unmount();
});

test("finished agents of an earlier wave stand one line each under Earlier, after the axis, while the latest wave keeps its lanes", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "explorer", "Map the router callers", "Map them."));
  await finish($, "a-1", "Mapped 14 callers of the router.");
  await w.clock.advance(5_000);
  await $.agent.spawn(spawnOf(2, "executor", "Fix the heading parser", "Fix it."));
  await $.agent.spawn(spawnOf(3, "architect", "Review the ledger", "Review it."));
  w.agents = running(3).slice(1);
  await finish($, "a-2", "Fixed.");
  w.agents = w.agents.slice(1);
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  const tree = await ui.drawn();

  const rows = body(tree).map((row) => row.trimEnd());
  expect([rows[0], rows[4], rows[6]]).toEqual([spread("architect  Review the ledger", "0s", TEXT), spread("executor  Fix the heading parser", "0s", TEXT), "✓ Fixed."]);
  expect(rows.slice(8, 14)).toEqual([
    expect.stringContaining("0s"),
    "       ▂ reads   ▄ edits   ▆ ran   █ failed",
    "",
    `Earlier ${rule(38)} 1 ─`,
    "✓ explorer · Map the router callers · Map…      0s",
    "",
  ]);
  expect(await ui.find({ key: "agent-a-1" })).toBeUndefined();
  const line = await ui.find({ key: "open-a-1" });
  expect([line?.props["label"], line?.props["plain"]]).toEqual(["explorer: Map the router callers", true]);
  await ui.unmount();
});

test("the latest wave's finished agents keep lanes newest first only as far as the rows hold", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  for (let n = 1; n <= 4; n++) await $.agent.spawn(spawnOf(n, "executor", `Task ${n}`, `Task ${n}.`));
  w.agents = running(4);
  for (let n = 2; n <= 4; n++) {
    await w.clock.advance(1000);
    await finish($, `a-${n}`, `Done ${n}.`);
  }
  w.agents = running(1);
  const ui = await $.ui.mount(pane("terminal", dockOf(17)));
  const tree = await ui.drawn();

  const lanes = await Promise.all([1, 2, 3, 4].map(async (n) => (await ui.find({ key: `agent-a-${n}` })) !== undefined));
  expect(lanes).toEqual([true, false, false, true]);
  const rows = body(tree);
  expect(rows.slice(7).map((row) => row.trimEnd())).toEqual([
    "",
    `Earlier ${rule(38)} 2 ─`,
    expect.stringMatching(/^✓ executor · Task 3 · Done 3\. +2s$/),
    expect.stringMatching(/^✓ executor · Task 2 · Done 2\. +1s$/),
    keysRow("1 working · 3 finished"),
  ]);
  await ui.unmount();
});

test("the Earlier heading keeps a row under it at the exact rows for one lane and two earlier agents, and a row fewer draws them compact with no heading", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "explorer", "One", "One."));
  await $.agent.spawn(spawnOf(2, "architect", "Two", "Two."));
  await finish($, "a-1", "First.");
  await finish($, "a-2", "Second.");
  await w.clock.advance(5_000);
  await $.agent.spawn(spawnOf(3, "executor", "Three", "Three."));
  w.agents = [{ id: "a-3", description: "", type: "x", status: "running" }];

  const exact = await $.ui.mount(pane("terminal", dockOf(13)));
  const rows = body(await exact.drawn());
  expect(rows.slice(3, 7)).toEqual([" ", `Earlier ${rule(38)} 2 ─`, expect.stringMatching(/^✓ /), expect.stringMatching(/^✓ /)]);
  expect(rows).toHaveLength(8);
  await exact.unmount();

  const short = await $.ui.mount(pane("terminal", dockOf(12)));
  const tight = body(await short.drawn());
  expect(tight.some((row) => row.startsWith("Earlier"))).toBe(false);
  expect(tight[0]).toStartWith("◆ executor  Three");
  expect(tight).toHaveLength(7);
  await short.unmount();
});

test("the axis and the legend explain the traces once every lane shows: both, the axis alone, or neither as the rows run out", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "explorer", "One", "One."));
  await finish($, "a-1", "First.");
  await w.clock.advance(5_000);
  await $.agent.spawn(spawnOf(2, "executor", "Two", "Two."));
  w.agents = running(2).slice(1);
  const drawnAt = async (rows: number) => {
    const ui = await $.ui.mount(pane("terminal", dockOf(rows)));
    const drawn = body(await ui.drawn());
    await ui.unmount();
    return [drawn.some((row) => row.endsWith(" now")), drawn.some((row) => row.includes("▂ reads"))];
  };

  expect(await drawnAt(15)).toEqual([true, true]);
  expect(await drawnAt(14)).toEqual([true, false]);
  expect(await drawnAt(13)).toEqual([false, false]);
});

test("the preview shows the lane that holds the ring: its latest calls with each outcome, as many as the rows left hold, and nothing under five rows", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "executor", "Fix it", "Fix it."));
  await $.agent.spawn(spawnOf(2, "explorer", "Map it", "Map it."));
  w.agents = running(2);
  for (let n = 1; n <= 5; n++) await read($, "a-2", `f${n}.ts`);
  await bash($, "a-2", "just broken");
  const preview = async (rows: number) => {
    const ui = await $.ui.mount(pane("terminal", dockOf(rows)));
    const drawn = body(await ui.drawn());
    await ui.unmount();
    const from = drawn.findIndex((row) => /^(executor|explorer) ─/.test(row));
    return from === -1 ? [] : drawn.slice(from, -1).filter((row) => row !== " ");
  };

  expect(await preview(40)).toEqual([`executor ${rule(18)} sonnet-5-5 · 0 calls ─`, "No tool calls yet."]);
  await $.ui.focus({ component: "Pane", requestId: "omca", element: "open-a-2", origin: { kind: "person" } });
  expect(await preview(40)).toEqual([
    `explorer ${rule(18)} sonnet-5-5 · 0 calls ─`,
    ...[1, 2, 3, 4, 5].map((n) => spread(`✓ Read    f${n}.ts`, "0ms", WIDTH)),
    spread("✗ Bash    just broken", "0ms", WIDTH),
  ]);
  // Two lanes, the axis and the legend take 10 rows of the body.
  expect((await preview(21)).slice(1)).toEqual([spread("✓ Read    f4.ts", "0ms", WIDTH), spread("✓ Read    f5.ts", "0ms", WIDTH), spread("✗ Bash    just broken", "0ms", WIDTH)]);
  expect(await preview(20)).toEqual([]);
});

test("once the current agent has ended the preview adds its reply under its calls, six rows at most, the last ending in the ellipsis", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "executor", "Fix it", "Fix it."));
  w.agents = running(1);
  await read($, "a-1", "a.ts");
  w.conversations.set("a-1", [{ role: "assistant", text: Array.from({ length: 9 }, (_, n) => `line **${n + 1}**`).join("\n"), toolUses: [] }]);
  const beforeEnd = await $.ui.mount(pane("terminal", DOCK_120));
  expect(body(await beforeEnd.drawn()).filter((row) => row.startsWith("line "))).toEqual([]);
  await beforeEnd.unmount();

  await finish($, "a-1", "line **1**");
  w.agents = [];
  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  const rows = body(await ui.drawn());
  const from = rows.findIndex((row) => row.startsWith("✓ Read"));
  expect(rows.slice(from + 1, from + 9)).toEqual([" ", "line 1", "line 2", "line 3", "line 4", "line 5", "line 6…", " "]);
  await ui.unmount();
});

test("a secret in a task, a call or a reply is masked wherever the tab draws it, and a home path is shortened", async ($, on) => {
  const w = world(on, {});
  const e = engine(on);
  const state = watchState(on);
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "executor", `Rotate ${SECRET}`, `${"word ".repeat(78)}${SECRET} tail`));
  w.agents = running(1);
  await bash($, "a-1", "cat /home/u/.env token=s3cr3t-value");
  const held = bash($, "a-1", "curl slow -H 'Authorization: Bearer FAKE.not-a-real-token.0000' /home/u/x");
  await w.clock.advance(0);
  const live = await $.ui.mount(pane("terminal", DOCK_200));
  const working = body(await live.drawn());
  expect(working[0]).toStartWith("executor  Rotate ‹masked›");
  expect(working[2]).toStartWith("running curl slow -H 'Authorization: Bearer ‹masked›' ~/x");
  expect(working.filter((row) => row.startsWith("✓ Bash")).map((row) => row.replace(/ +\d+ms$/, ""))).toEqual(["✓ Bash    cat ~/.env token=‹masked›"]);
  const whileRunning = JSON.stringify(await live.drawn()) + JSON.stringify([state("agents"), state("lanes")]);
  await live.unmount();

  e.release();
  await held;
  await finish($, "a-1", `Rotated ${SECRET} and token=s3cr3t-value in /home/u/.env`);
  w.agents = [];
  const ui = await $.ui.mount(pane("terminal", DOCK_200));
  const rows = body(await ui.drawn());
  expect(rows[2]?.trimEnd()).toBe("✓ Rotated ‹masked› and token=‹masked› in ~/.env");
  expect(rows).toContain("Rotated ‹masked› and token=‹masked› in ~/.env");
  for (const text of [whileRunning, JSON.stringify(await ui.drawn()), JSON.stringify([state("agents"), state("lanes"), state("pages")])]) {
    expect(text).not.toContain("sk-ant");
    expect(text).not.toContain("abcdefghij");
    expect(text).not.toContain("s3cr3t");
  }
  await ui.unmount();
});

async function threeAgents($: Engine, on: On) {
  const w = world(on, {});
  const e = engine(on, {
    "a-1": [{ uses: [{ name: "Read", input: {} }, { name: "Grep", input: {} }] }, { uses: [{ name: "Edit", input: {} }] }, { uses: [{ name: "Bash", input: {} }] }],
    "a-2": [{ uses: [{ name: "Glob", input: {} }] }, { uses: [{ name: "Grep", input: {} }] }],
    "a-3": [{ uses: [{ name: "Read", input: {} }] }],
  });
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "executor", "Fix the heading parser", "Fix it."));
  await $.agent.spawn(spawnOf(2, "explorer", "Map the router callers", "Map."));
  await $.agent.spawn(spawnOf(3, "architect", "Review the ledger design", "Review."));
  const listedCosts = [["a-1", 0.0371], ["a-2", 0.2349], ["a-3", 1.5]] as const;
  w.agents = listedCosts.map(([id, usd]) => ({ id, description: "", type: "x", status: "running", cost: { usd } }));
  await stepAll($, "a-1", 3);
  await stepAll($, "a-2", 2);
  await stepAll($, "a-3", 1);
  const held = bash($, "a-1", "bun test slow.spec.ts");
  await w.clock.advance(66_000);
  const release = async () => {
    e.release();
    await held;
  };
  return { w, release };
}

test("a body too short for every lane beside its mascot draws two rows each: who with its glyph, then the trace and what it does now", async ($, on) => {
  const { release } = await threeAgents($, on);
  const ui = await $.ui.mount(pane("terminal", DOCK_COMPACT));
  const tree = await ui.drawn();
  expect(await ui.find({ type: "Image" })).toBeUndefined();

  expect(body(tree)).toEqual([
    "◆ executor  Fix the heading parser   ~$0.04  1m06s",
    `  ${"▆".repeat(22)}  ${spread("running bun test…", "1m06s", 24)}`,
    "◆ explorer  Map the router callers   ~$0.23  1m06s",
    `  ${"▁".repeat(22)}  ${"starting".padEnd(24)}`,
    "◆ architect  Review the ledger des…  ~$1.50  1m06s",
    `  ${"▁".repeat(22)}  ${"starting".padEnd(24)}`,
    " ",
    " ",
    " ",
    " ",
    keysRow("3 working · 9.0k tokens · ~$1.77"),
  ]);
  const [glyph] = styled(childrenOf(nodeByKey(tree, "cells-open-a-1") as Node)[0]);
  expect(glyph).toEqual(["◆ ", "green_FOR_SUBAGENTS_ONLY", undefined]);
  expect((await ui.find({ key: "open-a-1" }))?.props["autoFocus"]).toBe(true);
  expect((await ui.find({ key: "open-a-2" }))?.props["autoFocus"]).toBeUndefined();
  await ui.unmount();

  const relaxed = await $.ui.mount(pane("terminal", dockOf(17)));
  const lanes = await relaxed.drawn();
  expect([1, 2, 3].map((n) => card(lanes, `a-${n}`).length)).toEqual([3, 3, 3]);
  expect((await relaxed.find({ type: "Image" }))?.props["key"]).toBe("mascot-a-1");
  await relaxed.unmount();
  await release();
});

test("a lane widens with the pane, its cost and time kept at the right edge and its trace as wide as its text", async ($, on) => {
  const { release } = await twoAtWork($, on);

  for (const [size, width] of [[INLINE_80, 65], [INLINE_200, 185]] as const) {
    const ui = await $.ui.mount(pane("terminal", size));
    const lane = card(await ui.drawn(), "a-1");
    expect(lane[0]).toBe(spread("executor  Fix the heading parser", "~$0.04  1m00s", width));
    expect(lane.map(displayWidth)).toEqual([width, width, width]);
    await ui.unmount();
  }
  await release();
});

test("a long task is cut to keep the cost and time whole, and no lane or row is wider than the pane at any width", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  const long = "Port the incremental lexer onto the shared token stream and keep every fixture ".repeat(3);
  await $.agent.spawn(spawnOf(1, "executor", long, "Port."));
  await $.agent.spawn(spawnOf(2, "explorer", "漢字の説明".repeat(20), "Map."));
  await $.agent.spawn(spawnOf(3, "architect", "Review", "Review."));
  w.agents = running(3).map((agent) => ({ ...agent, cost: { usd: 12.5 } }));
  await stepAll($, "a-1", 1);
  await read($, "a-1", `${"deep/".repeat(60)}x.ts`);
  await finish($, "a-3", long);
  w.agents = w.agents.slice(0, 2);
  await w.clock.advance(3_723_000);

  const sized = (columns: number) => {
    const base = pane("terminal", DOCK_120);
    return { ...base, props: { ...base.props, bodyColumns: columns } };
  };
  for (const columns of [24, 33, 54, 76, 117, 196]) {
    const ui = await $.ui.mount(sized(columns));
    const rows = body(await ui.drawn());
    // The pane's usable cells less the gutter.
    const width = columns - 4;
    expect(rows.filter((row) => displayWidth(row) > width)).toEqual([]);
    expect(rows[0]).toContain("~$12.50  1h02m");
    expect(rows[0]).toContain("…");
    await ui.unmount();
  }
});

test("agent glyphs are the mascot's stand-in where none is drawn: a type outside the roster keeps its glyph beside the same three rows", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  await $.agent.spawn({ ...spawnOf(1, "executor", "Survey the repo", "Survey it."), subagentType: "general-purpose" });
  w.agents = running(1);
  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  const tree = await ui.drawn();
  const [mascot] = childrenOf(nodeByKey(tree, "agent-a-1") as Node) as Node[];
  expect([mascot?.props?.["width"], textOf(mascot), (childrenOf(mascot as Node)[0] as Node).props?.["color"]]).toEqual([6, "◆", "inactive"]);
  expect(await ui.find({ type: "Image" })).toBeUndefined();
  expect(card(tree, "a-1")).toEqual([spread("general-purpose  Survey the repo", "0s", TEXT), `▁${" ".repeat(TEXT - 1)}`, "starting".padEnd(TEXT)]);
  await ui.unmount();
});

test("by default each agent draws its own Nerd Font icon on its compact lane", async ($, on) => {
  const w = world(on, {}, {}, { OMCA_GLYPHS: "" });
  engine(on);
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "executor", "Fix the heading parser", "Fix it."));
  await $.agent.spawn(spawnOf(2, "architect", "Review the ledger design", "Review it."));
  w.agents = running(2);
  await finish($, "a-2", "The ledger holds.");
  w.agents = w.agents.slice(0, 1);
  const ui = await $.ui.mount(pane("terminal", dockOf(11)));

  const rows = body(await ui.drawn());
  expect(rows[0]).toStartWith("\u{f085} executor  Fix the heading parser");
  expect(rows[2]).toStartWith("\u{f058} architect · Review the ledger design · …");
  await ui.unmount();
});

test("OMCA_GLYPHS=ascii draws the tab in ASCII, each agent's glyph in a one-cell gutter in place of the mascot", async ($, on) => {
  const { release } = await twoAtWork($, on, { OMCA_GLYPHS: "ascii" });
  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  const tree = await ui.drawn();
  const [gutter] = childrenOf(nodeByKey(tree, "agent-a-1") as Node) as Node[];
  expect([gutter?.props?.["width"], textOf(gutter)]).toEqual([1, "@"]);
  expect(await ui.find({ type: "Image" })).toBeUndefined();
  expect(await ui.find({ type: "Raster" })).toBeUndefined();
  const rows = body(tree);
  expect(rows[1]).toBe(`________._______________${">".repeat(24)}`);
  expect(rows).toEqual(expect.arrayContaining([expect.stringMatching(/^ {2}0s -+ 30s -+ now$/), "  . reads   = edits   # ran   x failed   > running", spread("* Bash    bun test slow.spec.ts", "30s", WIDTH)]));
  expect(rows.filter((row) => !isAscii(row))).toEqual([]);
  await ui.unmount();
  await release();
});

test("a screen reader gets the calls in words in place of traces, no mascot, axis or legend, and no redraw each second", async ($, on) => {
  const w = world(on, {});
  engine(on);
  spoken(on);
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "executor", "Fix the heading parser", "Fix it."));
  w.agents = running(1);
  await read($, "a-1", "a.ts");
  await read($, "a-1", "b.ts");
  await edit($, "a-1", "a.ts");
  await bash($, "a-1", "just test");
  await bash($, "a-1", "just broken");
  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  const tree = await ui.drawn();
  expect(card(tree, "a-1")[1]).toBe("2 reads, 1 edit, 1 command, 1 failure");
  expect(await ui.find({ type: "Image" })).toBeUndefined();
  expect(body(tree).filter((row) => /[▁▂▄▆█]|▂ reads| now$/.test(row))).toEqual([]);
  const redraws = w.invalidations;
  await w.clock.advance(1000);
  expect(w.invalidations).toBe(redraws);
  await ui.unmount();
});

test("the elapsed times move once a second while an agent runs", async ($, on) => {
  const w = world(on, {});
  const e = engine(on);
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "executor", "Fix it", "Fix it."));
  w.agents = running(1);
  const held = bash($, "a-1", "just slow");
  await w.clock.advance(0);
  const ui = await $.ui.mount(pane("terminal", DOCK_120));
  const times = async () => {
    const [who, , now] = card(await ui.drawn(), "a-1");
    return [who?.split(" ").at(-1), now?.split(" ").at(-1)];
  };

  expect(await times()).toEqual(["0s", "0s"]);
  const redraws = w.invalidations;
  await w.clock.advance(1000);
  expect(w.invalidations).toBeGreaterThan(redraws);
  expect(await times()).toEqual(["1s", "1s"]);
  await w.clock.advance(999);
  expect(await times()).toEqual(["1s", "1s"]);
  await w.clock.advance(1);
  expect(await times()).toEqual(["2s", "2s"]);
  await ui.unmount();
  e.release();
  await held;
});

test("the pane timer ends each lane the agent list reports completed, failed or killed, in that status's words", async ($, on) => {
  const { w, release } = await threeAgents($, on);
  w.agents = [
    { id: "a-1", description: "", type: "x", status: "completed" },
    { id: "a-2", description: "", type: "x", status: "failed" },
    { id: "a-3", description: "", type: "x", status: "killed" },
  ];
  await w.clock.advance(2000);
  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  const tree = await ui.drawn();
  expect(["a-1", "a-2", "a-3"].map((id) => card(tree, id)[2]?.trimEnd())).toEqual(["✓ done", "✗ failed", "! stopped"]);
  expect(body(tree).at(-1)).toBe(keysRow("3 finished · 9.0k tokens · ~$1.77"));
  await ui.unmount();
  await release();
});

test("agents past the inline body are counted on one row below the lanes, and the keys row stays", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.command.run(run("", 80));
  for (let n = 1; n <= 6; n++) await $.agent.spawn(spawnOf(n, "executor", `Port module ${n}`, `Port module ${n}.`));
  await finish($, "a-6", "Ported.");
  w.agents = running(5);
  const ui = await $.ui.mount(pane("terminal", INLINE_80));

  const rows = body(await ui.drawn());
  // The inline body of an 80x40 terminal is 11 rows: the tab bar, four compact lanes, the cue, the keys and a spare.
  expect(rows.filter((row) => row.includes("starting"))).toHaveLength(4);
  expect(rows.slice(-3)).toEqual(["↓ 2 more", keysRow("5 working · 1 finished · 2.5k tokens", 72), " "]);
  expect(rows).toHaveLength(11);
  await ui.unmount();
});

const SCROLL = { component: "Pane", requestId: "omca", offset: 0, origin: { kind: "person" }, pointer: { column: 4, row: 6 }, bodyRows: 15, contentRows: 16 } as const;

async function eightStarting($: Engine, on: On) {
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  for (let n = 1; n <= 8; n++) await $.agent.spawn(spawnOf(n, "executor", `Port module ${n}`, `Port module ${n}.`));
  w.agents = running(8);
  return w;
}

const lanesIn = (rows: readonly string[]) => rows.flatMap((row) => /^◆ executor {2}Port module (\d)/.exec(row)?.slice(1).map(Number) ?? []);

test("the wheel brings the lanes below the body into view and back, the cues counting the lanes hidden on each side", async ($, on) => {
  await eightStarting($, on);
  const ui = await $.ui.mount(pane("terminal", DOCK_COMPACT));
  const tick = (by: number) => $.ui.scroll({ ...SCROLL, by });
  const view = async () => {
    const rows = body(await ui.drawn());
    return { lanes: lanesIn(rows), cues: rows.filter((row) => /^[↑↓] \d+ more$/.test(row)), rows: rows.length };
  };

  expect(await view()).toEqual({ lanes: [1, 2, 3, 4], cues: ["↓ 4 more"], rows: 12 });
  await tick(1);
  expect(await view()).toEqual({ lanes: [2, 3, 4, 5], cues: ["↑ 1 more", "↓ 3 more"], rows: 12 });
  await tick(9);
  expect(await view()).toEqual({ lanes: [5, 6, 7, 8], cues: ["↑ 4 more"], rows: 12 });
  await tick(1);
  expect((await view()).cues).toEqual(["↑ 4 more"]);
  await tick(-1);
  expect(await view()).toEqual({ lanes: [4, 5, 6, 7], cues: ["↑ 3 more", "↓ 1 more"], rows: 12 });
  await tick(-9);
  expect(await view()).toEqual({ lanes: [1, 2, 3, 4], cues: ["↓ 4 more"], rows: 12 });
  await ui.unmount();
});

test("with lanes hidden, the arrows step the focus a lane, a page key a window of lanes and End and Home go to the ends, the window following", async ($, on) => {
  const w = await eightStarting($, on);
  const ui = await $.ui.mount(pane("terminal", DOCK_COMPACT));
  const { pointer: _pointer, ...keys } = SCROLL;
  const key = (by: number) => $.ui.scroll({ ...keys, by });
  const lanes = async () => lanesIn(body(await ui.drawn()));

  await $.ui.focus({ component: "Pane", requestId: "omca", element: "open-a-4", origin: { kind: "person" } });
  await key(1);
  expect(await lanes()).toEqual([2, 3, 4, 5]);
  await w.clock.advance(0);
  expect(focusRequests(w.logs).at(-1)).toBe("open-a-5");
  await key(-1);
  await key(-1);
  await key(-1);
  expect(await lanes()).toEqual([2, 3, 4, 5]);
  await key(-1);
  expect(await lanes()).toEqual([1, 2, 3, 4]);
  await key(SCROLL.bodyRows);
  expect(await lanes()).toEqual([2, 3, 4, 5]);
  await key(SCROLL.contentRows);
  expect(await lanes()).toEqual([5, 6, 7, 8]);
  await key(-SCROLL.contentRows);
  expect(await lanes()).toEqual([1, 2, 3, 4]);
  await ui.unmount();
});

test("with every lane in view the arrows are left to the engine and move no focus", async ($, on) => {
  const passed: number[] = [];
  on("ui.scroll", (_$, e) => (passed.push(e.by), {}));
  const w = await eightStarting($, on);
  const ui = await $.ui.mount(pane("terminal", dockOf(60)));
  const { pointer: _pointer, ...keys } = SCROLL;
  await $.ui.focus({ component: "Pane", requestId: "omca", element: "open-a-4", origin: { kind: "person" } });

  await $.ui.scroll({ ...keys, by: 1 });
  await w.clock.advance(0);

  expect(passed).toEqual([1]);
  expect(focusRequests(w.logs)).toEqual([]);
  await ui.unmount();
});

test("seven lanes fit the tab exactly: a blank between neighbours, none after the last, and a row fewer draws them compact", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  for (let n = 1; n <= 7; n++) await $.agent.spawn(spawnOf(n, "executor", `Port module ${n}`, `Port module ${n}.`));
  w.agents = running(7);
  // The tab bar, its line and a blank take 3 of the body rows, and the keys row one.
  const ui = await $.ui.mount(pane("terminal", dockOf(35)));

  const rows = body(await ui.drawn());
  expect(rows).toHaveLength(28);
  expect(rows.filter((row) => row === " ")).toHaveLength(6);
  expect(rows.slice(-5)).toEqual([" ", spread("executor  Port module 7", "0s", TEXT), `▁${" ".repeat(TEXT - 1)}`, "starting".padEnd(TEXT), keysRow("7 working")]);
  expect((await ui.find({ type: "Image" }))?.props["key"]).toBe("mascot-a-1");
  await ui.unmount();

  const short = await $.ui.mount(pane("terminal", dockOf(34)));
  expect(await short.find({ type: "Image" })).toBeUndefined();
  expect(card(await short.drawn(), "a-7")).toHaveLength(2);
  await short.unmount();
});

test("the empty state says what a lane is and what fills the tab, beside a sleeping mascot", async ($, on) => {
  world(on, {});
  engine(on);
  await $.command.run(run(""));
  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  const empty = nodeByKey(await ui.drawn(), "empty") as Node;
  const [mascot, words] = childrenOf(empty) as Node[];
  expect((childrenOf(mascot as Node) as Node[]).map((picture) => picture.props?.["key"])).toEqual(["mascot-empty"]);
  expect((childrenOf(words as Node) as Node[]).map(textOf)).toEqual([
    "No agents yet",
    "Each one gets a lane here with a live trace of what it does. Ask Claude to use the explorer to find something, and watch it work.",
  ]);
  await ui.unmount();
});

test("parallel spawns and calls each keep their own lane", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  await Promise.all([1, 2, 3].map((n) => $.agent.spawn(spawnOf(n, "executor", `Task ${n}`, `Task ${n}.`))));
  w.agents = running(3);
  await Promise.all([read($, "a-1", "a.ts"), bash($, "a-2", "just test"), edit($, "a-3", "c.ts")]);
  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  const tree = await ui.drawn();
  const lanes = ["a-1", "a-2", "a-3"].map((id) => card(tree, id));
  expect(lanes.map((lane) => [lane[0]?.split("  ")[1], lane[1]?.[0]])).toEqual([["Task 1", "▂"], ["Task 2", "▆"], ["Task 3", "▄"]]);
  expect(w.logs.filter((line) => line.startsWith("agentsTracker"))).toEqual([]);
  await ui.unmount();
});

test("twelve agents spawned at once each keep their row and their place in the count", async ($, on) => {
  const w = world(on, {});
  const ids = Array.from({ length: 12 }, (_, n) => `a-${n + 1}`);
  engine(on, Object.fromEntries(ids.map((id) => [id, [{ uses: [{ name: "Read", input: { file_path: `/work/${id}.ts` } }] }]])));
  await $.command.run(run(""));
  await Promise.all(ids.map((_, n) => $.agent.spawn(spawnOf(n + 1, "executor", `Task ${n + 1}`, `Task ${n + 1}.`))));
  w.agents = running(12);
  await Promise.all(ids.map((id) => stepAll($, id, 1)));

  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  expect(body(await ui.drawn()).find((row) => row.startsWith("v: Transcript"))).toContain("12 working · 18.0k tokens");
  expect(w.logs.filter((line) => line.startsWith("agentsTracker"))).toEqual([]);
  await ui.unmount();
});

type AgentRow = { status: string; endedAt: number | null; teammate: boolean };

const atoms = new Map<string, { value: unknown; version: number }>();
const agentRows = async (): Promise<Record<string, AgentRow>> => (atoms.get("agents")?.value ?? {}) as Record<string, AgentRow>;

test("a teammate stays open and idle between turns, runs again on its next step, and follows the engine's listed status", async ($, on) => {
  atoms.clear();
  on("state.get", (_$, e) => ({ value: atoms.get(e.key) ?? { value: undefined, version: 0 } }));
  on("state.set", (_$, e) => {
    const version = (atoms.get(e.key)?.version ?? 0) + 1;
    atoms.set(e.key, { value: e.value, version });
    return { value: { isSet: true, version } };
  });
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  await $.agent.spawn({ ...spawnOf(1, "executor", "Teammate work", "Do it."), isTeammate: true });
  await $.agent.spawn(spawnOf(2, "explorer", "Subagent work", "Find it."));
  expect((await agentRows())["a-1"]).toMatchObject({ status: "running", endedAt: null, teammate: true });
  expect((await agentRows())["a-2"]).toMatchObject({ teammate: false });

  await finish($, "a-1", "Turn one.");
  await finish($, "a-2", "Done.");
  expect((await agentRows())["a-1"]).toMatchObject({ status: "idle", endedAt: null });
  expect((await agentRows())["a-2"]).toMatchObject({ status: "answer" });
  expect((await agentRows())["a-2"]?.endedAt).not.toBeNull();

  await stepAll($, "a-1", 1);
  expect((await agentRows())["a-1"]).toMatchObject({ status: "running", endedAt: null });

  w.agents = [{ id: "a-1", description: "", type: "x", status: "idle" }];
  await w.clock.advance(2000);
  expect((await agentRows())["a-1"]).toMatchObject({ status: "idle", endedAt: null });
  w.agents = [{ id: "a-1", description: "", type: "x", status: "waiting" }];
  await w.clock.advance(2000);
  expect((await agentRows())["a-1"]).toMatchObject({ status: "waiting", endedAt: null });
  w.agents = [{ id: "a-1", description: "", type: "x", status: "running" }];
  await w.clock.advance(2000);
  expect((await agentRows())["a-1"]).toMatchObject({ status: "running", endedAt: null });
  w.agents = [{ id: "a-1", description: "", type: "x", status: "killed" }];
  await w.clock.advance(2000);
  expect((await agentRows())["a-1"]).toMatchObject({ status: "aborted" });
});

test("an idle teammate keeps a lane among the open ones, idle until it gets a message", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  await $.agent.spawn({ ...spawnOf(1, "executor", "Teammate work", "Do it."), isTeammate: true });
  await $.agent.spawn(spawnOf(2, "explorer", "Subagent work", "Find it."));
  await finish($, "a-1", "Turn one.");
  w.agents = [{ id: "a-1", description: "", type: "x", status: "idle" }, { id: "a-2", description: "", type: "x", status: "running" }];
  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  const tree = await ui.drawn();
  expect(["a-1", "a-2"].map((id) => card(tree, id)[2]?.trimEnd())).toEqual(["idle until it gets a message", "starting"]);
  expect(body(tree).at(-1)).toBe(keysRow("1 working · 1 waiting · 2.5k tokens"));
  await ui.unmount();
});

test("a lane's cost is the agent list's figure at the last step, marked as an estimate, and the keys row sums them", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "executor", "Price it", "Price it."));
  await $.agent.spawn(spawnOf(2, "explorer", "Trace it", "Trace it."));
  w.agents = [
    { id: "a-1", description: "", type: "x", status: "running", cost: { usd: 0.0482 } },
    { id: "a-2", description: "", type: "x", status: "running", cost: { usd: 0.0021 } },
  ];
  await stepAll($, "a-1", 2);
  await stepAll($, "a-2", 1);
  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  const tree = await ui.drawn();
  expect(["a-1", "a-2"].map((id) => card(tree, id)[0])).toEqual([spread("executor  Price it", "~$0.05  0s", TEXT), spread("explorer  Trace it", "<$0.01  0s", TEXT)]);
  expect(body(tree).at(-1)).toBe(keysRow("2 working · 4.5k tokens · ~$0.05"));
  await ui.unmount();
});

test("an agent the list holds no cost for, or that has reported no usage, shows no cost, not zero", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "executor", "Price it", "Price it."));
  await $.agent.spawn(spawnOf(2, "explorer", "Trace it", "Trace it."));
  w.agents = running(2);
  await stepAll($, "a-1", 2);
  const ui = await $.ui.mount(pane("terminal", DOCK_120));

  const tree = await ui.drawn();
  expect(["a-1", "a-2"].map((id) => card(tree, id)[0])).toEqual([spread("executor  Price it", "0s", TEXT), spread("explorer  Trace it", "0s", TEXT)]);
  expect(body(tree).at(-1)).toBe(keysRow("2 working · 3.0k tokens"));
  expect(JSON.stringify(tree)).not.toContain("$");
  await ui.unmount();
});

test("a resumed agent reopens its row and lane with the start and totals it had, and its next completion adds to its tokens and takes the engine's cost", async ($, on) => {
  const w = world(on, {});
  const last = new Map<string, Record<string, Record<string, unknown>>>();
  on("state.set", (_$, e, next) => (last.set(e.key, e.value as Record<string, Record<string, unknown>>), next(e)));
  engine(on, { "a-1": [{ uses: [{ name: "Read", input: {} }, { name: "Grep", input: {} }] }] });
  w.agents = [{ id: "a-1", description: "", type: "x", status: "running", cost: { usd: 0.0412 } }];
  const row = () => last.get("agents")?.["a-1"];
  const lane = () => last.get("lanes")?.["a-1"];

  await $.agent.spawn(spawnOf(1, "executor", "Fix the heading parser", "Fix the heading parser so fenced lines are skipped."));
  await w.clock.advance(10_000);
  await stepAll($, "a-1", 1);
  await finish($, "a-1", "Fixed.");
  const ended = row();
  expect(ended).toMatchObject({ status: "answer", inputTokens: 2000, outputTokens: 500 });
  expect(ended?.["costUsd"]).toBe(0.0412);
  expect(ended?.["endedAt"]).not.toBeNull();
  expect(w.toasts).toEqual([]);

  await w.clock.advance(20_000);
  await $.agent.spawn({ ...spawnOf(2, "executor", "Fix the heading parser", "Also skip indented fences."), resume: { agentId: "a-1" } });
  expect(row()).toEqual({ ...ended, status: "running", endedAt: null });
  expect(lane()).toEqual({ prompt: "Fix the heading parser so fenced lines are skipped.", calls: 2, tool: null, output: "", result: "" });

  w.agents = [{ id: "a-1", description: "", type: "x", status: "running", cost: { usd: 0.1031 } }];
  await stepAll($, "a-1", 1);
  await $.turn.complete({ answer: "Fixed again.", durationMs: 1000, isAborted: false, turnId: "t-a-1", reason: "answer", agentId: "a-1", usage: usage(3000, 700) });
  expect(row()).toMatchObject({ status: "answer", startedAt: ended?.["startedAt"], inputTokens: 5000, outputTokens: 1200 });
  expect(row()?.["endedAt"]).not.toBeNull();
  expect(row()?.["costUsd"]).toBe(0.1031);
  expect(w.toasts).toEqual([]);
});

test("an agent the list drops before it finishes keeps the last cost the list gave", async ($, on) => {
  const w = world(on, {});
  const last = new Map<string, Record<string, Record<string, unknown>>>();
  on("state.set", (_$, e, next) => (last.set(e.key, e.value as Record<string, Record<string, unknown>>), next(e)));
  engine(on);
  w.agents = [{ id: "a-1", description: "", type: "x", status: "running", cost: { usd: 0.0412 } }];

  await $.agent.spawn(spawnOf(1, "executor", "Fix the heading parser", "Fix the heading parser so fenced lines are skipped."));
  await stepAll($, "a-1", 1);
  w.agents = [];
  await finish($, "a-1", "Fixed.");
  expect(last.get("agents")?.["a-1"]).toMatchObject({ status: "answer", costUsd: 0.0412 });
});
