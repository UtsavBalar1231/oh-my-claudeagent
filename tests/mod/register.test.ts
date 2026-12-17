import { expect, test } from "claude-code/testing";
import { split, USAGE } from "../../hooks/omca-router.ts";
import { readOptions } from "../../hooks/register.ts";
import { PLUGIN, run } from "./world.ts";
const ATOMS = [
  "agentPage",
  "agents",
  "band",
  "costSample",
  "doctor",
  "lanes",
  "ledger",
  "nextActions",
  "notices",
  "pages",
  "pane",
  "runs",
  "stats",
  "tasks",
  "turns",
].map((key) => ({ plugin: PLUGIN, key }));
const ENGINE_SERVERS = { plugin: "engine", key: "servers" };
const ENGINE_CELL_PIXELS = { plugin: "engine", key: "cellPixels" };
const ENGINE_FOCUS = { plugin: "engine", key: "focus" };

test("the module registers exactly the dispatchers, env reads and atoms of the contract", async ($, on) => {
  const uses: unknown[] = [];
  on("plugin.register", (_$, e) => {
    if (e.name === PLUGIN) uses.push(e.uses);
    return { allow: true };
  });
  on("session.start", () => ({ cwd: "/engine" }));

  await $.session.start({ cwd: "/work", surface: "terminal", isInteractive: true });

  expect(uses).toEqual([
    {
      events: [
        "tool.check",
        "tool.call",
        "session.start",
        "session.load",
        "prompt.submit",
        "turn.start",
        "state.set",
        "turn.step",
        "turn.complete",
        "agent.spawn",
        "agent.report",
        "prompt.edit",
        "prompt.change",
        "prompt.autocomplete",
        "ui.close",
        "ui.focus",
        "ui.scroll",
        "command.run",
        "ui.render",
        "session.state",
      ],
      calls: [
        "agent.list",
        "clock.after",
        "clock.every",
        "clock.now",
        "command.register",
        "env.get",
        "env.set",
        "fs.copy",
        "fs.exists",
        "fs.list",
        "fs.read",
        "fs.remove",
        "fs.rename",
        "fs.stat",
        "fs.write",
        "mcp.connect",
        "process.run",
        "prompt.fill",
        "prompt.paint",
        "prompt.read",
        "prompt.submit",
        "session.append",
        "session.cwd",
        "session.id",
        "session.info",
        "session.messages",
        "session.model",
        "session.root",
        "session.surfaces",
        "session.usage",
        "session.version",
        "settings.read",
        "state.get",
        "state.set",
        "tool.list",
        "ui.blit",
        "ui.cancelNotify",
        "ui.copy",
        "ui.focus",
        "ui.invalidate",
        "ui.log",
        "ui.notify",
        "ui.open",
        "ui.panes",
        "ui.resolve",
        "ui.status",
        "ui.toast",
        "ui.view",
      ],
      env: {
        reads: [
          "CLAUDE_AFK_TIMEOUT_MS",
          "CLAUDE_CODE_DISABLE_ADVISOR_TOOL",
          "CLAUDE_CODE_DISABLE_FEATURE_FLAGS",
          "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
          "CLAUDE_CODE_EFFORT_LEVEL",
          "CLAUDE_CODE_ENABLE_TASKS",
          "CLAUDE_CODE_ENABLE_TODO_TOOLS",
          "CLAUDE_CODE_SUBAGENT_MODEL_FORCE",
          "CLAUDE_CODE_TASK_LIST_ID",
          "CLAUDE_CONFIG_DIR",
          "DISABLE_GROWTHBOOK",
          "DISABLE_TELEMETRY",
          "DO_NOT_TRACK",
          "HOME",
          "HOMEDRIVE",
          "HOMEPATH",
          "OMCA_DISABLED_HOOKS",
          "OMCA_GLYPHS",
          "OMCA_TASK_LIST_OWNER",
          "USERPROFILE",
        ],
        writes: ["CLAUDE_CODE_ENABLE_TODO_TOOLS", "CLAUDE_CODE_TASK_LIST_ID", "OMCA_TASK_LIST_OWNER"],
      },
      state: { reads: [ENGINE_CELL_PIXELS, ENGINE_FOCUS, ENGINE_SERVERS, ...ATOMS], writes: ATOMS, kept: ["agents", "lanes", "notices", "pages", "runs"].map((key) => ({ plugin: PLUGIN, key })) },
      hosts: { named: [], unread: ["ui.toast"] },
      registers: { command: [], tool: [], agent: [], unread: ["command.register"] },
    },
  ]);
});

test("the Bash check passes the engine's verdict through once, unchanged", async ($, on) => {
  const seen: unknown[] = [];
  on("tool.check", (_$, e) => (seen.push(e), { decision: "ask", reason: "Bash(ls:*) asks" }));

  const verdict = await $.tool.check({ tool: "Bash", input: { command: "ls build" } });

  expect(verdict).toEqual({ decision: "ask", reason: "Bash(ls:*) asks" });
  expect(seen).toEqual([{ tool: "Bash", input: { command: "ls build" } }]);
});

test("a Bash check whose dispatcher fails is denied by the registration's catch", async ($) => {
  const verdict = await $.tool.check({ tool: "Bash", input: { command: "ls" } });

  expect(verdict).toEqual({
    decision: "deny",
    reason: "OMCA's Bash guard failed, so the command was refused: no implementation for tool.check",
  });
});

test("the PowerShell check passes the engine's verdict through once, unchanged", async ($, on) => {
  const seen: unknown[] = [];
  on("tool.check", (_$, e) => (seen.push(e), { decision: "ask", reason: "PowerShell(Get-ChildItem) asks" }));

  const verdict = await $.tool.check({ tool: "PowerShell", input: { command: "Get-ChildItem build" } });

  expect(verdict).toEqual({ decision: "ask", reason: "PowerShell(Get-ChildItem) asks" });
  expect(seen).toEqual([{ tool: "PowerShell", input: { command: "Get-ChildItem build" } }]);
});

test("a PowerShell check whose dispatcher fails is denied by the registration's catch", async ($) => {
  const verdict = await $.tool.check({ tool: "PowerShell", input: { command: "Get-Date" } });

  expect(verdict).toEqual({
    decision: "deny",
    reason: "OMCA's Bash guard failed, so the command was refused: no implementation for tool.check",
  });
});

test("the deny catch covers the two shell tools alone: another tool's failed check is not turned into a deny", async ($) => {
  await expect($.tool.check({ tool: "Read", input: { file_path: "a.md" } })).rejects.toThrow(
    /no implementation for tool.check/,
  );
  await expect($.tool.check({ tool: "PowerShellX", input: { command: "Get-Date" } })).rejects.toThrow(
    /no implementation for tool.check/,
  );
});

test("each passthrough dispatcher calls next once and returns its answer", async ($, on) => {
  const calls: string[] = [];
  on("session.start", () => (calls.push("session.start"), { cwd: "/engine" }));
  on("turn.start", (_$, e) => (calls.push("turn.start"), { turnId: e.turnId }));
  on("turn.complete", (_$, e) => (calls.push("turn.complete"), { text: `${e.answer}!` }));
  on("agent.spawn", () => (calls.push("agent.spawn"), { model: "claude-sonnet-5-5", agentId: "a-1" }));
  on("ui.focus", () => (calls.push("ui.focus"), {}));
  on("ui.scroll", () => (calls.push("ui.scroll"), {}));

  expect(await $.session.start({ cwd: "/work", surface: "terminal", isInteractive: true })).toEqual({ cwd: "/engine" });
  expect(await $.turn.start({ text: "hi", turnId: "t-1" })).toEqual({ turnId: "t-1" });
  expect(
    await $.turn.complete({ answer: "done", durationMs: 4, isAborted: false, turnId: "t-1", reason: "answer", agentId: "a-1" }),
  ).toEqual({ text: "done!" });
  expect(
    await $.agent.spawn({
      tool_use_id: "toolu_1",
      prompt: "Read README.md.",
      description: "read",
      subagentType: "general-purpose",
      provider: { plugin: "engine", tier: "core" },
      parentModel: "claude-opus-5-5",
      background: false,
      fork: false,
    }),
  ).toEqual({ model: "claude-sonnet-5-5", agentId: "a-1" });
  expect(
    await $.ui.focus({ component: "Pane", requestId: "omca", element: "row-1", origin: { kind: "person" } }),
  ).toEqual({});
  expect(
    await $.ui.scroll({ component: "Pane", requestId: "omca", offset: 0, by: 1, bodyRows: 8, contentRows: 20, origin: { kind: "person" } }),
  ).toEqual({});
  expect(calls).toEqual([
    "session.start",
    "turn.start",
    "turn.complete",
    "agent.spawn",
    "ui.focus",
    "ui.scroll",
  ]);
});

test("the turn.step dispatcher streams every chunk and returns the response", async ($, on) => {
  const requests: unknown[] = [];
  on("turn.step", async function* (_$, e) {
    requests.push(e);
    yield { kind: "text", index: 0, text: "he" };
    yield { kind: "text", index: 0, text: "llo" };
    return { turnId: e.turnId, index: e.index, answer: "hello", toolUses: [], stopReason: "end_turn", usage: null };
  });

  const stream = $.turn.step({ turnId: "t-1", index: 0, model: "claude-opus-5-5", effort: "high", messageCount: 1 });
  const texts: string[] = [];
  let step = await stream.next();
  while (step.done !== true) {
    if (step.value.kind === "text") texts.push(step.value.text);
    step = await stream.next();
  }

  expect(texts).toEqual(["he", "llo"]);
  expect(step.value).toEqual({ turnId: "t-1", index: 0, answer: "hello", toolUses: [], stopReason: "end_turn", usage: null });
  expect(requests).toEqual([{ turnId: "t-1", index: 0, model: "claude-opus-5-5", effort: "high", messageCount: 1 }]);
});

test("the band and pane render dispatchers fall through to the engine's drawing while their features draw nothing", async ($, on) => {
  on("ui.render", ($, e) => {
    const { Text } = $.ui.resolve(e);
    return Text({ children: [`engine ${e.component}`] });
  });

  const band = await $.ui.mount({
    plugin: PLUGIN,
    surface: "terminal",
    component: "AbovePrompt",
    requestId: "band",
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking: false,
      maxRows: 10,
      bodyColumns: 80,
      scroll: { offset: 0, bodyRows: 9 },
      view: {},
    },
  });
  expect(await band.find({ type: "Text", text: "engine AbovePrompt" })).toBeDefined();
  await band.unmount();

  const pane = await $.ui.mount({
    plugin: PLUGIN,
    surface: "terminal",
    component: "Pane",
    requestId: "elsewhere",
    props: {
      title: "omca",
      isFocused: true,
      bodyColumns: 70,
      placement: "dock",
      scroll: { offset: 0, bodyRows: 30 },
      view: {},
    },
  });
  expect(await pane.find({ type: "Text", text: "engine Pane" })).toBeDefined();
  await pane.unmount();
});

test("/omca answers an unknown subcommand with its usage and runs no command", async ($, on) => {
  const calls: string[] = [];
  on("command.run", (_$, e) => (calls.push(e.args), { text: "engine output" }));

  expect(await $.command.run(run("statz"))).toEqual({
    text: `Unknown /omca subcommand "statz". ${USAGE}`,
  });
  expect(await $.command.run(run("plan"))).toEqual({
    text: `Unknown /omca subcommand "plan". ${USAGE}`,
  });
  expect(calls).toEqual([]);
});

test("the router splits the first word from the rest and keeps the rest verbatim", async () => {
  expect(split("")).toEqual({ name: "", rest: "" });
  expect(split("   ")).toEqual({ name: "", rest: "" });
  expect(split("stats")).toEqual({ name: "stats", rest: "" });
  expect(split("  stats  my  page ")).toEqual({ name: "stats", rest: "my  page" });
  expect(split("doctor\tnow")).toEqual({ name: "doctor", rest: "now" });
});

test("options default to a shown band, and take the stored values", async () => {
  expect(readOptions({})).toEqual({ showBand: true, enableKeywordTriggers: false, statusLine: true });
  expect(readOptions({ showBand: false, enableKeywordTriggers: true })).toEqual({ showBand: false, enableKeywordTriggers: true, statusLine: true });
  expect(readOptions({ showBand: "false", enableKeywordTriggers: "true", statuslineMode: "off" })).toEqual({ showBand: true, enableKeywordTriggers: false, statusLine: false });
});
