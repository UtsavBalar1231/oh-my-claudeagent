import type { Args, On } from "claude-code";
import { type Engine, expect } from "claude-code/testing";
import type { MetricsRecord } from "../../src/core/metrics.ts";
import { EVIDENCE_LOG_TOOL } from "../../src/core/verification.ts";
import { test } from "./kit.ts";
import { drain, LEDGER, pane, POSIX, ROOT, run, SESSION, spreadRows, usage, type World, world, write } from "./world.ts";

const METRICS = `${ROOT}/.omca/metrics`;
const SURFACES = ["terminal", "desktop"] as const;

const spawn = (subagentType: string, description: string): Args<"agent.spawn"> => ({
  tool_use_id: `toolu-${description}`,
  prompt: description,
  description,
  subagentType,
  provider: { plugin: "oh-my-claudeagent", tier: "user" },
  parentModel: "claude-opus-5-5",
  background: true,
  fork: false,
});

const complete = (agentId: string, fields: Partial<Args<"turn.complete">>): Args<"turn.complete"> =>
  ({ answer: "", durationMs: 0, isAborted: false, turnId: `t-${agentId}`, reason: "answer", agentId, ...fields }) as Args<"turn.complete">;

// The engine's types drop `agentId` from a tool call's input; its loop carries it, and so does the test engine.
const logEvidence = ($: Engine, agentId: string) =>
  $.tool.call({ tool: EVIDENCE_LOG_TOOL, evidence_type: "test", command: "just test", exit_code: 0, output_snippet: "ok", agentId } as never);

type Tool = { isError: boolean; result: unknown; text: string | undefined };

function engine(on: On, files: Readonly<Record<string, string>> = {}): { w: World; writes: [string, unknown][]; tool: Tool } {
  const w = world(on, files);
  const writes: [string, unknown][] = [];
  const tool: Tool = { isError: false, result: {}, text: undefined };
  on("tool.call", () => ({ result: tool.result, text: tool.text ?? (tool.isError ? "refused" : "logged"), ...(tool.isError && { isError: true }) }) as never);
  // A record lands when its temp file is moved into place.
  on("fs.write", (_$, e) => (write(w, e.path, e.text), { value: undefined }));
  w.onMove = (to, text) => writes.push([w.spelled(to), JSON.parse(text)]);
  const models: Record<string, readonly [string, string]> = {
    "oh-my-claudeagent:executor": ["claude-sonnet-5-5", "a-1"],
    "oh-my-claudeagent:explorer": ["claude-haiku-4-5", "a-2"],
    "oh-my-claudeagent:architect": ["claude-fable-5-1", "../escape"],
  };
  on("agent.spawn", (_$, e) => {
    const [model, agentId] = models[e.subagentType] ?? ["claude-opus-5-5", "a-9"];
    return { model, agentId: e.resume?.agentId ?? agentId };
  });
  on("turn.step", async function* (_$, e) {
    const counted = e.agentId === "a-1" ? usage(2000, 500, "claude-sonnet-5-5", 10_000, 1000) : null;
    return { turnId: e.turnId, index: e.index, answer: "", toolUses: [], stopReason: "end_turn", usage: counted };
  });
  on("turn.complete", (_$, e) => ({ text: e.answer }));
  return { w, writes, tool };
}

// An entry inside every delegation's window, as another agent's evidence_log call leaves it.
const OTHERS_EVIDENCE = { [LEDGER]: JSON.stringify({ entries: [{ type: "test", command: "just test", exit_code: 0, output_snippet: "ok", timestamp: "2026-10-02T12:00:45Z" }] }) };

test("each delegation is written running at spawn and overwritten once when its turn completes or aborts, with only its own evidence", async ($, on) => {
  const { w, writes } = engine(on, OTHERS_EVIDENCE);
  w.surfaces = [];

  await $.agent.spawn(spawn("oh-my-claudeagent:executor", "Fix the parser"));
  await w.clock.advance(30_000);
  await $.agent.spawn(spawn("oh-my-claudeagent:explorer", "Find the callers"));
  const running1: MetricsRecord = {
    session_id: "s1",
    agent_id: "a-1",
    agent_type: "oh-my-claudeagent:executor",
    model: "claude-sonnet-5-5",
    effort: null,
    started_at: "2026-10-02T12:00:00.000Z",
    ended_at: null,
    duration_ms: null,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    outcome: "running",
    evidence_logged: null,
    checks_run: 0,
    checks_failed: 0,
    last_check_exit: null,
    task_id: null,
    reopened: false,
  };
  const running2: MetricsRecord = {
    ...running1,
    agent_id: "a-2",
    agent_type: "oh-my-claudeagent:explorer",
    model: "claude-haiku-4-5",
    started_at: "2026-10-02T12:00:30.000Z",
  };
  expect(writes).toEqual([
    [`${METRICS}/s1/a-1.json`, running1],
    [`${METRICS}/s1/a-2.json`, running2],
  ]);

  w.agents = [
    { id: "a-1", description: "", type: "x", status: "running", cost: { usd: 0.0348 } },
    { id: "a-2", description: "", type: "x", status: "running" },
  ];
  await drain($.turn.step({ turnId: "t-a-1", index: 0, model: "claude-sonnet-5-5", effort: "high", messageCount: 1, agentId: "a-1" }));
  await drain($.turn.step({ turnId: "t-a-2", index: 0, model: "claude-haiku-4-5", messageCount: 1, agentId: "a-2" }));
  await logEvidence($, "a-1");
  await w.clock.advance(60_000);
  await $.turn.complete(complete("a-1", { answer: "Fixed the parser.", durationMs: 90_000, usage: usage(2000, 500, "claude-sonnet-5-5", 10_000, 1000) }));
  await w.clock.advance(15_000);
  await $.turn.complete(complete("a-2", { reason: "aborted", isAborted: true, durationMs: 75_000 }));

  expect(writes.slice(2)).toEqual([
    [
      `${METRICS}/s1/a-1.json`,
      {
        ...running1,
        effort: "high",
        ended_at: "2026-10-02T12:01:30.000Z",
        duration_ms: 90_000,
        input_tokens: 13_000,
        output_tokens: 500,
        estimated_cost_usd: 0.0348,
        outcome: "completed",
        evidence_logged: true,
      },
    ],
    [
      `${METRICS}/s1/a-2.json`,
      {
        ...running2,
        ended_at: "2026-10-02T12:01:45.000Z",
        duration_ms: 75_000,
        estimated_cost_usd: null,
        outcome: "aborted",
        evidence_logged: false,
      },
    ],
  ]);

  await w.clock.advance(5_000);
  await $.turn.complete(complete("a-1", { answer: "A later run of the same agent." }));
  await $.turn.complete(complete("a-7", { answer: "Never spawned here." }));
  await $.turn.complete({ answer: "The main loop.", durationMs: 1_000, isAborted: false, turnId: "t-main", reason: "answer" });
  expect(writes).toHaveLength(4);

  expect(await $.command.run(run("stats"))).toEqual({});
  const headline = "$0.03+  2 agent runs in 1 session";
  const tokens = (rule: number) => [`Tokens per run ${"─".repeat(rule)} most 13.5k ─`, "█  ", "█  ", "█  ", "█  ", "█  "];
  const drawn = {
    terminal: [
      headline,
      `◆ executor  ${"▆".repeat(14)}   $0.03   1 run   1m30s`,
      "◆ explorer                 no cost   1 run   1m15s",
      "! explorer was stopped in 1 of 1 run",
      ...tokens(22),
      "r: Reload                   Claude Code's estimate",
    ],
    desktop: [
      headline,
      "r: Reload  Claude Code's estimate",
      `◆ executor  ${"▆".repeat(15)}   $0.03   1 run   1m30s`,
      "◆ explorer                  no cost   1 run   1m15s",
      "! explorer was stopped in 1 of 1 run",
      ...tokens(23),
    ],
  };
  for (const surface of SURFACES) {
    const ui = await $.ui.mount(pane(surface, { columns: 120, rows: 40, placement: "dock" }));
    const body = spreadRows(await ui.drawn()).slice(surface === "terminal" ? 2 : 1);
    expect(body.filter((row) => row.trim() !== "")).toEqual(drawn[surface]);
    await ui.unmount();
  }
});

test("an agent the list holds no cost for is recorded with a null cost, not zero", async ($, on) => {
  const { w, writes } = engine(on);
  await $.agent.spawn(spawn("oh-my-claudeagent:executor", "Fix the parser"));
  await drain($.turn.step({ turnId: "t-a-1", index: 0, model: "claude-sonnet-5-5", messageCount: 1, agentId: "a-1" }));
  await w.clock.advance(1_000);
  await $.turn.complete(complete("a-1", { reason: "error", answer: "" }));

  expect(writes.at(-1)?.[1]).toMatchObject({
    input_tokens: 13_000,
    output_tokens: 500,
    estimated_cost_usd: null,
    outcome: "empty",
    evidence_logged: false,
  });
});

test("an evidence_log call that returned an error records no evidence", async ($, on) => {
  const { w, writes, tool } = engine(on, OTHERS_EVIDENCE);
  await $.agent.spawn(spawn("oh-my-claudeagent:executor", "Fix the parser"));
  tool.isError = true;
  await logEvidence($, "a-1");
  await w.clock.advance(60_000);
  await $.turn.complete(complete("a-1", { answer: "Fixed." }));

  expect(writes.at(-1)?.[1]).toMatchObject({ agent_id: "a-1", outcome: "completed", evidence_logged: false });
});

test("an agent whose row a rewind took still ends its record", async ($, on) => {
  let isRewound = false;
  on("state.get", (_$, e, next) => (isRewound && e.key === "agents" ? { value: { value: {}, version: 9 } as never } : next(e)));
  const { w, writes } = engine(on);
  await $.agent.spawn(spawn("oh-my-claudeagent:executor", "Fix the parser"));
  isRewound = true;
  await w.clock.advance(16_000);
  await $.turn.complete(complete("a-1", { isAborted: true, reason: "aborted", usage: usage(2000, 500) }));
  expect(writes.at(-1)?.[1]).toMatchObject({ agent_id: "a-1", outcome: "aborted", duration_ms: 16_000, ended_at: "2026-10-02T12:00:16.000Z", input_tokens: 2000, output_tokens: 500 });
});

test("an unsafe agent id names no file and writes nothing", async ($, on) => {
  const { w, writes } = engine(on);
  await $.agent.spawn(spawn("oh-my-claudeagent:architect", "Review"));
  expect(writes).toEqual([]);
  expect(w.logs).toContain('metrics: no record for session "s1" agent "../escape"');
});

test("a teammate writes no delegation record at spawn or when its turn completes", async ($, on) => {
  const { writes } = engine(on);
  await $.agent.spawn({ ...spawn("oh-my-claudeagent:executor", "Fix the parser"), isTeammate: true });
  await $.turn.complete(complete("a-1", { answer: "Fixed." }));
  expect(writes).toEqual([]);
});

test("a resumed delegation is rewritten running with its start and tokens, and its next completion adds to them", async ($, on) => {
  const { w, writes } = engine(on);
  w.agents = [{ id: "a-1", description: "", type: "x", status: "running" }];
  await $.agent.spawn(spawn("oh-my-claudeagent:executor", "Fix the parser"));
  await drain($.turn.step({ turnId: "t-a-1", index: 0, model: "claude-sonnet-5-5", messageCount: 1, agentId: "a-1" }));
  await w.clock.advance(30_000);
  await $.turn.complete(complete("a-1", { answer: "Fixed.", usage: usage(2000, 500, "claude-sonnet-5-5", 10_000, 1000) }));
  expect(writes.at(-1)?.[1]).toMatchObject({ outcome: "completed", input_tokens: 13_000, output_tokens: 500 });

  await w.clock.advance(60_000);
  await $.agent.spawn({ ...spawn("oh-my-claudeagent:executor", "Fix the parser"), resume: { agentId: "a-1" } });
  expect(writes.at(-1)?.[1]).toMatchObject({
    agent_id: "a-1",
    started_at: "2026-10-02T12:00:00.000Z",
    ended_at: null,
    duration_ms: null,
    input_tokens: 13_000,
    output_tokens: 500,
    outcome: "running",
  });

  await drain($.turn.step({ turnId: "t-a-1", index: 0, model: "claude-sonnet-5-5", messageCount: 1, agentId: "a-1" }));
  await w.clock.advance(30_000);
  await $.turn.complete(complete("a-1", { answer: "Fixed again.", usage: usage(1000, 200) }));
  expect(writes.at(-1)?.[1]).toMatchObject({
    started_at: "2026-10-02T12:00:00.000Z",
    ended_at: "2026-10-02T12:02:00.000Z",
    duration_ms: 120_000,
    input_tokens: 14_000,
    output_tokens: 700,
    outcome: "completed",
  });
});

test("a delegation whose check finished counts as logged, since the server records that run itself", async ($, on) => {
  const { w, writes } = engine(on);
  w.surfaces = [];
  await $.agent.spawn(spawn("oh-my-claudeagent:executor", "Fix the parser"));
  await $.agent.spawn(spawn("oh-my-claudeagent:explorer", "Find the callers"));
  await $.agent.spawn(spawn("oh-my-claudeagent:build-fixer", "Fix the build"));
  w.agents = [
    { id: "a-1", description: "", type: "x", status: "running" },
    { id: "a-2", description: "", type: "x", status: "running" },
    { id: "a-9", description: "", type: "x", status: "running" },
  ];
  await $.tool.call({ tool: "Bash", command: "bun test", agentId: "a-1" } as never);
  await $.tool.call({ tool: "Bash", command: "ls src", agentId: "a-2" } as never);
  await $.tool.call({ tool: "Bash", command: "bun test 2>&1 | tail -5", agentId: "a-9" } as never);
  await $.turn.complete(complete("a-1", { answer: "Fixed." }));
  await $.turn.complete(complete("a-2", { answer: "Found them." }));
  await $.turn.complete(complete("a-9", { answer: "Fixed the build." }));

  const finished = Object.fromEntries(writes.slice(3).map(([path, record]) => [path, (record as MetricsRecord).evidence_logged]));
  expect(finished).toEqual({ [`${METRICS}/s1/a-1.json`]: true, [`${METRICS}/s1/a-2.json`]: false, [`${METRICS}/s1/a-9.json`]: false });
});

// A shell call as the subagent's loop makes it; the test engine carries `agentId` the types drop.
const shell = ($: Engine, agentId: string, tool: "Bash" | "PowerShell", command: string) => $.tool.call({ tool, command, agentId } as never);

const RAN = { stdout: "ok", stderr: "", interrupted: false };
type Check = { command?: string; tool?: "Bash" | "PowerShell"; isError?: boolean; text?: string; result?: unknown };

// Runs a delegation through the calls in order, then returns the record its completion writes.
async function checked($: Engine, on: On, calls: readonly Check[], resumed = false): Promise<MetricsRecord> {
  const { w, writes, tool } = engine(on);
  await $.agent.spawn(spawn("oh-my-claudeagent:executor", "Fix the parser"));
  if (resumed) {
    await $.turn.complete(complete("a-1", { answer: "Fixed." }));
    await $.agent.spawn({ ...spawn("oh-my-claudeagent:executor", "Fix the parser"), resume: { agentId: "a-1" } });
  }
  for (const call of calls) {
    tool.isError = call.isError ?? false;
    tool.text = call.text;
    tool.result = call.result ?? RAN;
    await shell($, "a-1", call.tool ?? "Bash", call.command ?? "just test");
  }
  await w.clock.advance(1_000);
  await $.turn.complete(complete("a-1", { answer: "Done." }));
  return writes.at(-1)?.[1] as MetricsRecord;
}

const FAILED_RUN: Check = { command: "just lint", isError: true, text: "Exit code 2\nerror: recipe `lint` failed" };

test("a delegation counts the verification commands that finished, the ones that exited non-zero and the last one's exit code", async ($, on) => {
  const record = await checked($, on, [
    { command: "just test" },
    { command: 'echo "just test"' },
    { command: "ls src" },
    FAILED_RUN,
    { command: "just ci", result: { ...RAN, backgroundTaskId: "bg-1" } },
    { command: "bun test", tool: "PowerShell" },
  ]);
  expect(record).toMatchObject({ checks_run: 3, checks_failed: 1, last_check_exit: 0 });
});

test("a check that exited non-zero is the last exit code, and counts as failed", async ($, on) => {
  expect(await checked($, on, [{}, FAILED_RUN])).toMatchObject({ checks_run: 2, checks_failed: 1, last_check_exit: 2 });
});

const UNKNOWN: readonly (readonly [string, Check])[] = [
  ["a call refused at the permission check", { isError: true, text: "Permission to use Bash with command just test has been denied." }],
  ["an errored result with no exit line", { isError: true, text: "the shell could not start" }],
  ["a run sent to the background", { result: { ...RAN, backgroundTaskId: "bg-1" } }],
  ["a run Claude Code moved to the background for an agent report", { result: { ...RAN, backgroundedForAgentReport: true } }],
  ["an interrupted run", { result: { ...RAN, interrupted: true } }],
  ["an interrupted run that errored", { isError: true, text: "Exit code 130", result: { ...RAN, interrupted: true } }],
];

for (const [name, call] of UNKNOWN) {
  test(`${name} counts as no check and leaves the last exit code and the counts as they were`, async ($, on) => {
    expect(await checked($, on, [{}, call])).toMatchObject({ checks_run: 1, checks_failed: 0, last_check_exit: 0 });
  });
}

test("a delegation whose every check result is unknown records no check and no exit code", async ($, on) => {
  expect(await checked($, on, UNKNOWN.map(([, call]) => call))).toMatchObject({ checks_run: 0, checks_failed: 0, last_check_exit: null });
});

const HIDDEN: Check = { result: { ...RAN, hiddenRunFailure: "FAIL src/parser.spec.ts" } };

test("a failure a pipe hid from the exit code counts as run and failed, and stores a non-zero exit that cannot read as a pass", async ($, on) => {
  expect(await checked($, on, [HIDDEN])).toMatchObject({ checks_run: 1, checks_failed: 1, last_check_exit: 1 });
});

test("a pipe-hidden failure after a pass replaces the pass as the last exit code", async ($, on) => {
  expect(await checked($, on, [{}, HIDDEN])).toMatchObject({ checks_run: 2, checks_failed: 1, last_check_exit: 1 });
});

test("a delegation that ran no check records zero counts and no exit code", async ($, on) => {
  expect(await checked($, on, [])).toMatchObject({ checks_run: 0, checks_failed: 0, last_check_exit: null });
});

test("a resumed delegation counts its checks on from its first run", async ($, on) => {
  expect(await checked($, on, [{}, FAILED_RUN], true)).toMatchObject({ checks_run: 2, checks_failed: 1, last_check_exit: 2 });
});

const LIST = `${POSIX.home}/.claude/tasks/${SESSION}`;
const taskFile = (id: string, subject: string, run: string, status: string) =>
  [`${LIST}/${id}.json`, JSON.stringify({ id, subject, description: "", activeForm: "", status, owner: "", blocks: [], blockedBy: [], metadata: { run } })] as const;
const planned = (...tasks: readonly (readonly [string, string, string, string])[]) => Object.fromEntries(tasks.map((task) => taskFile(...task)));

const recordAt = (writes: readonly [string, unknown][], index: number): MetricsRecord => writes.at(index)?.[1] as MetricsRecord;

const MOVED = (from: string, to: string) => ({ success: true, taskId: "1", updatedFields: ["status"], statusChange: { from, to } });

// The conversation's own call on a task takes its run on, which is what makes the run's tasks candidates.
const update = ($: Engine, tool: Tool, taskId: string, result: unknown = MOVED("pending", "in_progress"), agentId?: string) => {
  tool.result = result;
  return $.tool.call({ tool: "TaskUpdate", taskId, status: "in_progress", ...(agentId === undefined ? {} : { agentId }) } as never);
};

const spawned = (writes: readonly [string, unknown][]) =>
  writes.map(([, record]) => record as MetricsRecord).filter((record) => record.outcome === "running").map((record) => record.task_id);

test("a delegation records the one in-progress run task its prompt names, and null for none, for two, and for a run the conversation never touched", async ($, on) => {
  const { writes, tool } = engine(
    on,
    planned(["1", "Port the parser", "plan", "in_progress"], ["2", "Update the docs", "plan", "pending"], ["3", "Add the migration", "other", "in_progress"]),
  );
  await update($, tool, "1");
  await $.agent.spawn(spawn("oh-my-claudeagent:executor", "Port the parser"));
  await $.agent.spawn(spawn("oh-my-claudeagent:explorer", "Find the callers of the loader"));
  await $.agent.spawn(spawn("oh-my-claudeagent:reviewer", "Port the parser, then Update the docs"));
  expect(spawned(writes)).toEqual(["1", null, "1"]);

  await $.agent.spawn(spawn("oh-my-claudeagent:build-fixer", "Add the migration"));
  expect(recordAt(writes, -1).task_id).toBeNull();
});

test("a prompt that quotes a completed blocker still finds the in-progress task it is for", async ($, on) => {
  const { writes, tool } = engine(on, planned(["1", "Map the auth flow", "plan", "completed"], ["2", "Port the parser", "plan", "in_progress"], ["3", "Add the migration", "plan", "pending"]));
  await update($, tool, "2");
  await $.agent.spawn(spawn("oh-my-claudeagent:executor", "Port the parser. It builds on Map the auth flow and comes before Add the migration."));
  expect(spawned(writes)).toEqual(["2"]);
});

test("with two tasks in progress each prompt finds its own, and a prompt naming both finds neither", async ($, on) => {
  const { writes, tool } = engine(on, planned(["1", "Port the parser", "plan", "in_progress"], ["2", "Update the docs", "plan", "in_progress"]));
  await update($, tool, "1");
  await $.agent.spawn(spawn("oh-my-claudeagent:executor", "Port the parser"));
  await $.agent.spawn(spawn("oh-my-claudeagent:explorer", "Update the docs"));
  await $.agent.spawn(spawn("oh-my-claudeagent:reviewer", "Port the parser and Update the docs"));
  expect(spawned(writes)).toEqual(["1", "2", null]);
});

test("with no task in progress the delegation names none", async ($, on) => {
  const { writes, tool } = engine(on, planned(["1", "Port the parser", "plan", "pending"], ["2", "Update the docs", "plan", "completed"]));
  await update($, tool, "1");
  await $.agent.spawn(spawn("oh-my-claudeagent:executor", "Port the parser"));
  await $.agent.spawn(spawn("oh-my-claudeagent:explorer", "Update the docs"));
  expect(spawned(writes)).toEqual([null, null]);
});

test("only a successful update that moves a completed task back to in progress marks the newest finished delegation of that task reopened", async ($, on) => {
  const { w, writes, tool } = engine(on, planned(["1", "Port the parser", "plan", "in_progress"], ["2", "Update the docs", "plan", "pending"]));
  await update($, tool, "1");
  await $.agent.spawn(spawn("oh-my-claudeagent:executor", "Port the parser"));
  await update($, tool, "1", MOVED("completed", "in_progress"));
  expect(recordAt(writes, -1)).toMatchObject({ outcome: "running", reopened: false });

  await w.clock.advance(5_000);
  await $.turn.complete(complete("a-1", { answer: "Ported." }));
  expect(recordAt(writes, -1)).toMatchObject({ agent_id: "a-1", task_id: "1", outcome: "completed", reopened: false });
  const before = writes.length;

  await update($, tool, "1", MOVED("pending", "in_progress"));
  await update($, tool, "1", { success: true, taskId: "1", updatedFields: [] });
  await update($, tool, "1", MOVED("in_progress", "in_progress"));
  await update($, tool, "1", MOVED("in_progress", "completed"));
  await update($, tool, "1", MOVED("completed", "pending"));
  await update($, tool, "1", { success: false, taskId: "1", updatedFields: [], error: "Task not found" });
  await update($, tool, "1", { success: false, taskId: "1", updatedFields: [], statusChange: { from: "completed", to: "in_progress" } });
  await update($, tool, "2", MOVED("completed", "in_progress"));
  await update($, tool, "1", MOVED("completed", "in_progress"), "a-2");
  tool.isError = true;
  await update($, tool, "1", MOVED("completed", "in_progress"));
  tool.isError = false;
  expect(writes).toHaveLength(before);

  await update($, tool, "1", MOVED("completed", "in_progress"));
  expect(writes).toHaveLength(before + 1);
  expect(writes.at(-1)).toEqual([`${METRICS}/s1/a-1.json`, { ...recordAt(writes, -2), reopened: true }]);
  await update($, tool, "1", MOVED("completed", "in_progress"));
  expect(writes).toHaveLength(before + 1);
});

test("a delegation resumed after it was reopened keeps its task and its reopened mark", async ($, on) => {
  const { w, writes, tool } = engine(on, planned(["1", "Port the parser", "plan", "in_progress"]));
  await update($, tool, "1");
  await $.agent.spawn(spawn("oh-my-claudeagent:executor", "Port the parser"));
  await w.clock.advance(5_000);
  await $.turn.complete(complete("a-1", { answer: "Ported." }));
  await update($, tool, "1", MOVED("completed", "in_progress"));
  await $.agent.spawn({ ...spawn("oh-my-claudeagent:executor", "Carry on"), resume: { agentId: "a-1" } });
  expect(recordAt(writes, -1)).toMatchObject({ outcome: "running", task_id: "1", reopened: true });
  await $.turn.complete(complete("a-1", { answer: "Done." }));
  expect(recordAt(writes, -1)).toMatchObject({ outcome: "completed", task_id: "1", reopened: true });
});
