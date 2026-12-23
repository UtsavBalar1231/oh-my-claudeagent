import type { On } from "claude-code";
import { expect } from "claude-code/testing";
import { test } from "./kit.ts";
import { drain, focusRequests, pane, rows, run, usage, world } from "./world.ts";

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

// The test engine answers no plugin's `$.ui.focus`, so each request the pane sends shows as its log line.

function engine(on: On): void {
  let spawned = 0;
  on("agent.spawn", () => ({ model: "claude-sonnet-5-5", agentId: `a-${++spawned}` }));
  on("turn.step", async function* (_$, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: "",
      toolUses: [{ name: "Read", input: { file_path: "/work/src/parser.ts" } }],
      stopReason: "tool_use",
      usage: usage(1200, 300),
    };
  });
  on("turn.complete", (_$, e) => ({ text: e.answer }));
}

test("on desktop a running lane and a finished one each draw a still picture beside one Button of their rows, with no axis and no preview", async ($, on) => {
  const w = world(on, {});
  w.surfaces = ["desktop"];
  engine(on);
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "executor", "Fix the heading parser"));
  await $.agent.spawn(spawnOf(2, "explorer", "Map the router callers"));
  await drain($.turn.step({ turnId: "t-a-1", index: 0, model: "claude-sonnet-5-5", effort: "high", messageCount: 1, agentId: "a-1" }));
  await $.turn.complete({ answer: "Mapped 14 callers.", durationMs: 1000, isAborted: false, turnId: "t-a-2", reason: "answer", agentId: "a-2", usage: usage(2000, 500) });
  w.agents = [{ id: "a-1", description: "", type: "x", status: "running" }];

  const ui = await $.ui.mount(pane("desktop"));
  const drawn = rows(await ui.drawn()).join("\n");

  expect(drawn).toContain("executor  Fix the heading parser");
  expect(drawn).toContain("explorer  Map the router callers");
  expect(drawn).toContain("✓ Mapped 14 callers.");
  expect(drawn).toContain("1 working · 1 finished");
  expect(drawn).not.toContain("▂ reads");
  expect(drawn).not.toContain("No tool calls yet.");
  expect((await ui.find({ type: "Svg" }))?.props["alt"]).toBe("executor working");
  expect((await ui.find({ type: "Svg" }))?.props["isInteractive"]).toBeUndefined();
  expect((await ui.find({ key: "open-a-1" }))?.props["label"]).toBe("executor: Fix the heading parser");
  await ui.unmount();
});

test("on Desktop every lane draws however short the pane, where the terminal windows them under a cue", async ($, on) => {
  const w = world(on, {});
  w.surfaces = ["desktop"];
  engine(on);
  await $.command.run(run(""));
  for (let n = 1; n <= 8; n += 1) await $.agent.spawn(spawnOf(n, "executor", `Port module ${n}`));
  w.agents = Array.from({ length: 8 }, (_, n) => ({ id: `a-${n + 1}`, description: "", type: "x", status: "running" }));
  const SHORT = { columns: 120, rows: 16, placement: "dock" } as const;
  const drawnOn = async (surface: "desktop" | "terminal") => {
    const ui = await $.ui.mount(pane(surface, SHORT));
    const drawn = rows(await ui.drawn());
    await ui.unmount();
    return drawn;
  };

  const desktop = await drawnOn("desktop");
  expect(Array.from({ length: 8 }, (_, n) => desktop.some((row) => row.includes(`Port module ${n + 1}`)))).toEqual(Array(8).fill(true));
  expect(desktop.filter((row) => row.includes("more"))).toEqual([]);
  expect((await drawnOn("terminal")).some((row) => row.includes("more"))).toBe(true);
});

test("a seat other than inline, such as the desktop app's widget, draws as docked", async ($, on) => {
  const w = world(on, {});
  engine(on);
  await $.command.run(run(""));
  for (let n = 1; n <= 8; n += 1) await $.agent.spawn(spawnOf(n, "executor", `Port module ${n}`));
  w.agents = Array.from({ length: 8 }, (_, n) => ({ id: `a-${n + 1}`, description: "", type: "x", status: "running" }));
  const docked = pane("terminal", { columns: 120, rows: 16, placement: "dock" });
  const drawnAt = async (placement: "dock" | "inline" | "widget") => {
    const ui = await $.ui.mount({ ...docked, props: { ...docked.props, placement } });
    const drawn = JSON.stringify(await ui.drawn(), (key, value: unknown) => (key === "press" ? undefined : value));
    await ui.unmount();
    return drawn;
  };

  const dock = await drawnAt("dock");
  expect(await drawnAt("widget")).toEqual(dock);
  expect(await drawnAt("inline")).not.toEqual(dock);
});

test("on desktop opening an agent's page focuses its Back key, and Back focuses the lane again", async ($, on) => {
  const w = world(on, {});
  w.surfaces = ["desktop"];
  engine(on);
  await $.command.run(run(""));
  await $.agent.spawn(spawnOf(1, "executor", "Fix the heading parser"));
  w.agents = [{ id: "a-1", description: "", type: "x", status: "running" }];
  const ui = await $.ui.mount(pane("desktop"));

  await ui.press({ key: "open-a-1" });
  await w.clock.advance(1);
  expect(await ui.find({ key: "b" })).toBeDefined();
  expect(focusRequests(w.logs).at(-1)).toBe("b");

  await ui.press({ key: "b" });
  await w.clock.advance(1);
  expect(focusRequests(w.logs).at(-1)).toBe("open-a-1");
  await ui.unmount();
});
