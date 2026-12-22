import type { McpConnectResult, On } from "claude-code";
import { type Engine, expect } from "claude-code/testing";
import { followServers, serverCheck } from "../../hooks/server-check.ts";
import type { Host } from "../../hooks/host.ts";
import { test } from "./kit.ts";
import { ROOT, SESSION, type World, world, write } from "./world.ts";

const MARKER = `${ROOT}/.omca/state/mod/${SESSION}.json`;
const OFF = "its tools, guidance and stop gates are off for this session";
const NO_BUN =
  `bun is not on PATH, so the omca server did not start and ${OFF}. Install bun 1.4.2 or later and restart Claude Code. ` +
  "In Claude Desktop or VS Code, put bun's folder (usually ~/.bun/bin) on the PATH the app starts with.";

type Seen = { connects: string[]; runs: string[][]; world: World; answer: McpConnectResult | { deny: string }; hold: Promise<void> | undefined };

function engine(on: On, connect: McpConnectResult | { deny: string }, bun: "ok" | "missing" | "failing"): Seen {
  const w = world(on);
  const seen: Seen = { connects: [], runs: [], world: w, answer: connect, hold: undefined };
  on("session.start", (_$, e) => ({ cwd: e.cwd }));
  on("turn.start", (_$, e) => ({ turnId: e.turnId }));
  on("session.usage", () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits: [] } }));
  on("command.register", (_$, e) => ({ value: { command: e.name } }));
  on("fs.write", (_$, e) => (write(w, e.path, e.text), { value: undefined }));
  on("mcp.connect", async (_$, e) => {
    seen.connects.push(e.server);
    await seen.hold;
    return "deny" in seen.answer ? { deny: seen.answer.deny } : { value: seen.answer };
  });
  on("process.run", (_$, e) => {
    seen.runs.push([...e.argv]);
    if (bun === "missing") return { deny: "spawn bun ENOENT" };
    const exitCode = bun === "failing" ? 127 : 0;
    return { value: { exitCode, stdout: "1.4.2\n", stderr: "", isStdoutTruncated: false, isStderrTruncated: false } };
  });
  return seen;
}

const start = ($: Engine) => $.session.start({ cwd: ROOT, surface: "terminal", isInteractive: true });
const refused = (message: string): McpConnectResult => ({ isConnected: false, reason: "failed", message });

test("a connected omca server says nothing and never looks for bun", async ($, on) => {
  const seen = engine(on, { isConnected: true, server: "plugin:oh-my-claudeagent:omca" }, "ok");
  await start($);
  expect(seen.connects).toEqual(["omca"]);
  expect(seen.runs).toEqual([]);
  expect(seen.world.said).toEqual([]);
});

test("a refused server with no bun on PATH says what is missing and how to fix it", async ($, on) => {
  const seen = engine(on, refused("spawn bun ENOENT"), "missing");
  await start($);
  expect(seen.runs).toEqual([["bun", "--version"]]);
  expect(seen.world.said).toEqual([NO_BUN]);
});

test("a refused server with a bun that exits non-zero says bun is missing", async ($, on) => {
  const seen = engine(on, refused("exit 127"), "failing");
  await start($);
  expect(seen.world.said).toEqual([NO_BUN]);
});

test("a refused server with bun present quotes the engine's reason and points at /mcp", async ($, on) => {
  const seen = engine(on, { isConnected: false, reason: "disabled", message: "the server is turned off" }, "ok");
  await start($);
  expect(seen.world.said).toEqual([`the omca server is not connected (the server is turned off), so ${OFF}. Run /mcp to see why.`]);
});

test("a connect the engine refuses is logged to debug, says nothing on screen and leaves the marker written", async ($, on) => {
  const seen = engine(on, { deny: "connect unavailable" }, "ok");
  await start($);
  expect(seen.world.said).toEqual([]);
  expect(seen.world.logs).toContain("serverCheck post session.start failed: connect unavailable");
  expect(seen.world.files.has(MARKER)).toBe(true);
});

test("a connected server is asked at each main turn, and nothing shows", async ($, on) => {
  const seen = engine(on, { isConnected: true, server: "plugin:oh-my-claudeagent:omca" }, "ok");
  await start($);
  await $.turn.start({ text: "go", turnId: "t-1" });
  await seen.world.clock.settle();
  await $.turn.start({ text: "again", turnId: "t-2" });
  await seen.world.clock.settle();
  expect(seen.connects).toEqual(["omca", "omca", "omca"]);
  expect(seen.runs).toEqual([]);
  expect(seen.world.said).toEqual([]);
  expect(seen.world.statuses).toEqual([undefined]);
});

test("a server lost mid-session pins the line at the next main turn, says why once, and clears after a reconnect", async ($, on) => {
  const seen = engine(on, { isConnected: true, server: "plugin:oh-my-claudeagent:omca" }, "ok");
  await start($);
  seen.answer = refused("Connection closed");
  await $.turn.start({ text: "go", turnId: "t-1" });
  await seen.world.clock.settle();
  expect(seen.world.said).toEqual([`the omca server is not connected (Connection closed), so ${OFF}. Run /mcp to see why.`]);
  expect(seen.world.statuses).toEqual([undefined, "server not connected, stop gates are off. Run /mcp"]);

  await $.turn.start({ text: "still off", turnId: "t-2" });
  await seen.world.clock.settle();
  expect(seen.world.said).toHaveLength(1);
  expect(seen.world.statuses).toHaveLength(2);

  seen.answer = { isConnected: true, server: "plugin:oh-my-claudeagent:omca" };
  await $.turn.start({ text: "back", turnId: "t-3" });
  await seen.world.clock.settle();
  expect(seen.world.statuses).toEqual([undefined, "server not connected, stop gates are off. Run /mcp", undefined]);
});

test("a server lost mid-session with no bun left on PATH names bun", async ($, on) => {
  const seen = engine(on, { isConnected: true, server: "plugin:oh-my-claudeagent:omca" }, "missing");
  await start($);
  seen.answer = refused("spawn bun ENOENT");
  await $.turn.start({ text: "go", turnId: "t-1" });
  await seen.world.clock.settle();
  expect(seen.world.said).toEqual([NO_BUN]);
  expect(seen.world.statuses).toEqual([undefined, "bun is not on PATH, so the server and stop gates are off"]);
});

test("a refused server pins a status line naming the fix, and says why in the transcript only once", async ($, on) => {
  const seen = engine(on, refused("exit 1"), "ok");
  await start($);
  await $.turn.start({ text: "go", turnId: "t-1" });
  expect(seen.world.statuses).toEqual(["server not connected, stop gates are off. Run /mcp"]);
  expect(seen.world.said).toEqual([`the omca server is not connected (exit 1), so ${OFF}. Run /mcp to see why.`]);
});

test("with no bun on PATH the status line names bun", async ($, on) => {
  const seen = engine(on, refused("spawn bun ENOENT"), "missing");
  await start($);
  expect(seen.world.statuses).toEqual(["bun is not on PATH, so the server and stop gates are off"]);
});

test("a pinned session asks again at each main turn, and clears the line once the server connects", async ($, on) => {
  const seen = engine(on, refused("exit 1"), "ok");
  await start($);
  await $.turn.start({ text: "go", turnId: "t-1" });
  await seen.world.clock.settle();
  expect(seen.connects).toEqual(["omca", "omca"]);
  expect(seen.world.statuses).toHaveLength(1);

  seen.answer = { isConnected: true, server: "plugin:oh-my-claudeagent:omca" };
  await $.turn.start({ text: "again", turnId: "t-2" });
  await seen.world.clock.settle();
  expect(seen.world.statuses).toEqual(["server not connected, stop gates are off. Run /mcp", undefined]);

  await $.turn.start({ text: "and again", turnId: "t-3" });
  await seen.world.clock.settle();
  expect(seen.connects).toEqual(["omca", "omca", "omca", "omca"]);
  expect(seen.world.statuses).toEqual(["server not connected, stop gates are off. Run /mcp", undefined]);
});

test("a subagent's turn does not ask again", async ($, on) => {
  const seen = engine(on, refused("exit 1"), "ok");
  await start($);
  await $.turn.start({ text: "go", turnId: "t-1", agentId: "a-1" });
  await seen.world.clock.settle();
  expect(seen.connects).toEqual(["omca"]);
});

test("a server that hangs while connecting holds up no turn, and only one ask runs at a time", async ($, on) => {
  const seen = engine(on, refused("exit 1"), "ok");
  await start($);
  let answer = () => {};
  seen.hold = new Promise<void>((resolve) => (answer = resolve));
  await $.turn.start({ text: "go", turnId: "t-1" });
  await seen.world.clock.advance(1);
  await $.turn.start({ text: "again", turnId: "t-2" });
  await seen.world.clock.advance(1);
  answer();
  await seen.world.clock.settle();
  expect(seen.connects).toEqual(["omca", "omca"]);
});

test("a turn that starts while the launch ask hangs adds no second ask, so the server's failure is said once", async ($, on) => {
  const seen = engine(on, refused("timed out"), "ok");
  let answer = () => {};
  seen.hold = new Promise<void>((resolve) => (answer = resolve));
  const starting = start($);
  await seen.world.clock.advance(1);
  await $.turn.start({ text: "go", turnId: "t-1" });
  await seen.world.clock.advance(1);
  answer();
  await starting;
  await seen.world.clock.settle();
  expect(seen.connects).toEqual(["omca"]);
  expect(seen.world.said).toHaveLength(1);
  expect(seen.world.statuses).toEqual(["server not connected, stop gates are off. Run /mcp"]);

  await $.turn.start({ text: "again", turnId: "t-2" });
  await seen.world.clock.settle();
  expect(seen.connects).toEqual(["omca", "omca"]);
  expect(seen.world.said).toHaveLength(1);
});

test("an ask the engine refuses logs why, keeps the line and asks again next turn", async ($, on) => {
  const seen = engine(on, refused("exit 1"), "ok");
  await start($);
  seen.answer = { deny: "connect unavailable" };
  await $.turn.start({ text: "go", turnId: "t-1" });
  await seen.world.clock.settle();
  expect(seen.world.logs.some((line) => line.startsWith("server-check: asking again failed:"))).toBe(true);
  expect(seen.world.statuses).toHaveLength(1);

  await $.turn.start({ text: "again", turnId: "t-2" });
  await seen.world.clock.settle();
  expect(seen.connects).toEqual(["omca", "omca", "omca"]);
});

test("an engine servers value that is served stops the turn's own ask", async ($, on) => {
  const seen = engine(on, { isConnected: true, server: "plugin:oh-my-claudeagent:omca" }, "ok");
  on("state.get", () => ({ value: { value: [{ name: "plugin:oh-my-claudeagent:omca", scope: "plugin", state: "connected" }], version: 1 } }));
  await start($);
  await $.turn.start({ text: "go", turnId: "t-1" });
  await seen.world.clock.settle();
  expect(seen.connects).toEqual(["omca"]);
});

test("an engine servers value that is undefined falls back to the turn's own ask", async ($, on) => {
  const seen = engine(on, { isConnected: true, server: "plugin:oh-my-claudeagent:omca" }, "ok");
  on("state.get", () => ({ value: { value: undefined, version: 0 } }));
  await start($);
  await $.turn.start({ text: "go", turnId: "t-1" });
  await seen.world.clock.settle();
  expect(seen.connects).toEqual(["omca", "omca"]);
});

// The test kit's `$` has no `state` noun, so it cannot raise the engine's `state.set`: the handler runs
// on a stand-in host, and the live QA run covers the wiring.
type Entry = { name: string; scope: string; state: "connected" | "pending" | "failed" | "needs-auth" | "disabled" };

function standIn(answer: McpConnectResult) {
  const said: string[] = [];
  const statuses: (string | undefined)[] = [];
  const connects: string[] = [];
  const host = {
    plugin: { name: "oh-my-claudeagent", root: "/plugin" },
    log: () => {},
    mcp: { connect: async (server: string) => (connects.push(server), answer) },
    process: { run: async () => ({ exitCode: 0, stdout: "1.4.2\n", stderr: "", isStdoutTruncated: false, isStderrTruncated: false }) },
    ui: { say: (text: string) => said.push(text), status: (text: string | undefined) => statuses.push(text) },
  } as unknown as Host;
  return { host, said, statuses, connects };
}

const listed = (name: string, state: Entry["state"]): { value: Entry[] } => ({
  value: [
    { name: "plugin:other:x", scope: "plugin", state: "connected" },
    { name, scope: "plugin", state },
  ],
});
const OMCA = "plugin:oh-my-claudeagent:omca";

// A pinned line or a learned name left by an earlier test is cleared by a connected launch connect.
async function reset(): Promise<void> {
  const fake = standIn({ isConnected: true, server: OMCA });
  await serverCheck["session.start"]?.post?.(fake.host, { cwd: ROOT } as never, { cwd: ROOT } as never);
}

test("a connected entry clears a pinned status and asks nothing", async () => {
  await reset();
  const fake = standIn(refused("exit 1"));
  await followServers(fake.host, listed(OMCA, "failed"));
  await followServers(fake.host, listed(OMCA, "connected"));
  expect(fake.statuses).toEqual(["server not connected, stop gates are off. Run /mcp", undefined]);
  expect(fake.connects).toEqual(["omca"]);
});

test("a failed entry warns once, with the message from one connect", async () => {
  await reset();
  const fake = standIn(refused("Connection closed"));
  await followServers(fake.host, listed(OMCA, "failed"));
  await followServers(fake.host, listed(OMCA, "needs-auth"));
  expect(fake.connects).toEqual(["omca"]);
  expect(fake.said).toEqual([`the omca server is not connected (Connection closed), so ${OFF}. Run /mcp to see why.`]);
});

test("a pending entry, an absent entry and an undefined value do nothing", async () => {
  await reset();
  const fake = standIn(refused("exit 1"));
  await followServers(fake.host, listed(OMCA, "pending"));
  await followServers(fake.host, { value: [{ name: "plugin:other:x", scope: "plugin", state: "failed" }] });
  await followServers(fake.host, { value: undefined });
  expect(fake.connects).toEqual([]);
  expect(fake.said).toEqual([]);
  expect(fake.statuses).toEqual([]);
});

test("the entry is the name the launch connect reported, else the plugin's own, and never a suffix", async () => {
  await reset();
  const fake = standIn({ isConnected: true, server: "plugin:renamed:omca" });
  await followServers(fake.host, listed("renamed:omca", "failed"));
  expect(fake.connects).toEqual([]);

  await serverCheck["session.start"]?.post?.(fake.host, { cwd: ROOT } as never, { cwd: ROOT } as never);
  await followServers(fake.host, listed(OMCA, "failed"));
  expect(fake.connects).toEqual(["omca"]);
  expect(fake.said).toEqual([]);

  const refusal = standIn(refused("exit 1"));
  await followServers(refusal.host, listed("plugin:renamed:omca", "failed"));
  expect(refusal.said).toHaveLength(1);
});

test("a pinned warning learns the server's name from one connect, clears, and a later change matches that name", async () => {
  await reset();
  const other = "plugin:other-name:omca";
  const pinning = standIn(refused("exit 1"));
  await followServers(pinning.host, listed(OMCA, "failed"));
  expect(pinning.statuses).toEqual(["server not connected, stop gates are off. Run /mcp"]);

  const learning = standIn({ isConnected: true, server: other });
  await followServers(learning.host, listed(other, "connected"));
  expect(learning.connects).toEqual(["omca"]);
  expect(learning.statuses).toEqual([undefined]);

  const later = standIn(refused("Connection closed"));
  await followServers(later.host, listed(other, "failed"));
  expect(later.connects).toEqual(["omca"]);
  expect(later.said).toEqual([`the omca server is not connected (Connection closed), so ${OFF}. Run /mcp to see why.`]);
});

test("a pinned warning stays pinned when the connect still reports the server not connected", async () => {
  await reset();
  await followServers(standIn(refused("exit 1")).host, listed(OMCA, "failed"));
  const fake = standIn(refused("exit 1"));
  await followServers(fake.host, listed("plugin:other-name:omca", "connected"));
  expect(fake.connects).toEqual(["omca"]);
  expect(fake.statuses).toEqual([]);
  expect(fake.said).toEqual([]);
});

test("no connect is asked for an unmatched entry while nothing is pinned", async () => {
  await reset();
  const fake = standIn({ isConnected: true, server: "plugin:other-name:omca" });
  await followServers(fake.host, listed("plugin:other-name:omca", "failed"));
  expect(fake.connects).toEqual([]);
});

test("a failure the engine reports while the launch ask runs is said once", async () => {
  await reset();
  const fake = standIn(refused("exit 1"));
  await Promise.all([
    followServers(fake.host, listed(OMCA, "failed")),
    serverCheck["session.start"]?.post?.(fake.host, { cwd: ROOT } as never, { cwd: ROOT } as never),
  ]);
  expect(fake.said).toHaveLength(1);
  expect(fake.statuses).toEqual(["server not connected, stop gates are off. Run /mcp"]);
});

test("a server that connects while bun answers leaves no warning pinned", async () => {
  await reset();
  const fake = standIn(refused("exit 1"));
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  const { run } = fake.host.process;
  const host = { ...fake.host, process: { run: async (...args: Parameters<typeof run>) => (await held, run(...args)) } } as Host;
  const failing = followServers(host, listed(OMCA, "failed"));
  await Promise.resolve();
  await Promise.resolve();
  await followServers(host, listed(OMCA, "connected"));
  answer();
  await failing;
  expect(fake.said).toEqual([]);
  expect(fake.statuses.at(-1)).toBeUndefined();
});

test("a turn asks again when a served value says failed and nothing was said, and stops once it was", async ($, on) => {
  const seen = engine(on, { isConnected: true, server: OMCA }, "ok");
  on("state.get", () => ({ value: { value: listed(OMCA, "failed").value, version: 1 } }));
  await start($);
  seen.answer = { deny: "busy" };
  await $.turn.start({ text: "go", turnId: "t-1" });
  await seen.world.clock.settle();
  expect(seen.world.said).toEqual([]);
  seen.answer = refused("Connection closed");
  for (const turnId of ["t-2", "t-3"]) {
    await $.turn.start({ text: "again", turnId });
    await seen.world.clock.settle();
  }
  expect(seen.world.said).toHaveLength(1);
  expect(seen.connects).toEqual(["omca", "omca", "omca"]);
});
