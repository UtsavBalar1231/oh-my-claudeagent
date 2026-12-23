import type { On } from "claude-code";
import { type Engine, expect, type Plugin } from "claude-code/testing";
import { displayWidth } from "../../src/core/ui-kit.ts";
import { test } from "./kit.ts";
import { childrenOf, isAscii, LEDGER, type Node, nodeByKey, PLUGIN, POSIX, spreadRows, textOf, world, write, type World } from "./world.ts";

const LIST = `${POSIX.home}/.claude/tasks/run-list`;
const RUN = "dotman-rewrite";

type Fields = { id: string; status?: string; blockedBy?: string[]; metadata?: Record<string, unknown> };

const stored = ({ id, status = "pending", blockedBy = [], metadata = {} }: Fields) =>
  JSON.stringify({ id, subject: `Task ${id}`, description: "", activeForm: "", status, blocks: [], blockedBy, metadata: { run: RUN, ...metadata } });

const put = (w: World, ...tasks: readonly Fields[]) => {
  for (const task of tasks) write(w, `${LIST}/${task.id}.json`, stored(task));
};

// The seeded run: 1-5 done, 6 and 7 running, 8 closed as blocked, 9 pending, 10 final.
const SEEDED: readonly Fields[] = [
  ...[1, 2, 3, 4, 5].map((id) => ({ id: String(id), status: "completed" })),
  { id: "6", status: "in_progress" },
  { id: "7", status: "in_progress" },
  { id: "8", status: "in_progress", metadata: { blocked: "git 2.25 has no --porcelain=v2" } },
  { id: "9" },
  { id: "10", metadata: { final: true } },
];

type Row = { type: string; name?: string; content: { type: string; text?: string }[]; data?: unknown };
type Appending = { rows: Row[]; deny: string | undefined };

function setup(on: On, env: Readonly<Record<string, string>> = {}, updated: Record<string, unknown> | (() => Record<string, unknown>) = {}): { w: World; appending: Appending; fills: string[] } {
  const w = world(on, {}, {}, { CLAUDE_CODE_TASK_LIST_ID: "run-list", ...env });
  const appending: Appending = { rows: [], deny: undefined };
  const fills: string[] = [];
  on("session.start", (_$, e) => ({ cwd: e.cwd }));
  on("command.register", (_$, e) => ({ value: { command: e.name } }));
  on("turn.start", (_$, e) => ({ turnId: e.turnId }));
  on("turn.complete", (_$, e) => ({ text: e.answer }));
  on("prompt.fill", (_$, e) => (fills.push(e.text), { isFilled: true }));
  on("ui.render", ($, e) => $.ui.resolve(e).Text({ children: [`engine ${e.component}`] }));
  on("tool.call", (_$, e) => ({ result: e.tool === "TaskCreate" ? { task: { id: "1", subject: "Task 1" } } : typeof updated === "function" ? updated() : updated }) as never);
  on("session.append", (_$, e, next) => {
    appending.rows.push(e.message);
    return appending.deny === undefined ? next(e) : { deny: appending.deny };
  });
  return { w, appending, fills };
}

const start = ($: Engine) => $.session.start({ cwd: POSIX.root, surface: "terminal", isInteractive: true });

async function turn($: Engine, work: () => void | Promise<void> = () => {}, agentId?: string): Promise<void> {
  await $.turn.start({ text: "go", turnId: "t-1", ...(agentId !== undefined && { agentId }) });
  await work();
  await $.turn.complete({ answer: "done", durationMs: 1, isAborted: false, turnId: "t-1", reason: "answer", ...(agentId !== undefined && { agentId }) });
}

// The conversation's own task calls, which take their run on; the list is shared with the checkout's other sessions.
const create = ($: Engine) => $.tool.call({ tool: "TaskCreate", subject: "Task 1", description: "" });
const update = ($: Engine, taskId: string) => $.tool.call({ tool: "TaskUpdate", taskId });

const dataOf = (row: Row | undefined): unknown => row?.data;

// A test cannot mount a plugin's own component. This inline plugin draws it inside a `Placed` drawing,
// with the row's props carried as JSON in the drawing's `id`.
const DRAW: Plugin = {
  name: "taskrow-draw",
  register(on) {
    on("ui.render", { component: "Placed" }, ($, e) => $.ui.render({ plugin: "oh-my-claudeagent", component: "taskrow", props: JSON.parse(e.props.id) }));
  },
};

async function rowOf($: Engine, data: unknown, columns = 120, surface: "terminal" | "desktop" = "terminal"): Promise<string[]> {
  const props = { text: "plain text", data };
  const mounted = await $.ui.mount({ plugin: PLUGIN, surface, component: "Placed", requestId: "row:t-1", viewport: { columns, rows: 40 }, props: { id: JSON.stringify(props), plugin: PLUGIN } });
  const rows = spreadRows(await mounted.drawn());
  await mounted.unmount();
  return rows;
}

const band = ($: Engine, bodyColumns = 120, view: { agentId?: string } = {}) =>
  $.ui.mount({
    plugin: PLUGIN,
    surface: "terminal",
    component: "AbovePrompt",
    requestId: "band",
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns, scroll: { offset: 0, bodyRows: 9 }, view },
  });

test("a turn that creates a run appends one named system row, naming what it created", { plugins: [DRAW] }, async ($, on) => {
  const { w, appending } = setup(on);
  await start($);
  await turn($, async () => {
    put(w, ...[1, 2, 3, 4, 5].map((id) => ({ id: String(id) })), { id: "6", metadata: { final: true } });
    await create($);
  });

  expect(appending.rows).toEqual([
    {
      type: "system",
      name: "oh-my-claudeagent.taskrow",
      content: [{ type: "text", text: "◆ dotman-rewrite  0/6 · +6 tasks · /tasklist" }],
      data: {
        summary: { name: RUN, done: 0, total: 6, running: [], blocked: [], isOpen: true },
        changes: { created: 6, completed: [], started: [], blocked: [], isFinalDone: false },
      },
    },
  ]);
  expect(await rowOf($, dataOf(appending.rows[0]))).toEqual(["◆ dotman-rewrite  0/6 · +6 tasks · /tasklist"]);
});

test("each turn's row names only what that turn changed, and a turn that changed nothing appends none", { plugins: [DRAW] }, async ($, on) => {
  const { w, appending } = setup(on);
  put(w, ...SEEDED);
  await start($);
  await turn($);
  expect(appending.rows).toEqual([]);

  await turn($, async () => {
    put(w, { id: "6", status: "completed" }, { id: "9", status: "in_progress" });
    await update($, "9");
  });
  expect(await rowOf($, dataOf(appending.rows[0]))).toEqual(["◆ dotman-rewrite  6/10 · ✓ #6 · ◐ #9 · /tasklist"]);

  await turn($, async () => {
    put(w, { id: "9", status: "in_progress", metadata: { blocked: "needs a decision" } });
    await update($, "9");
  });
  expect(await rowOf($, dataOf(appending.rows[1]))).toEqual(["◆ dotman-rewrite  6/10 · ⊗ #9 blocked · /tasklist"]);
  expect(await rowOf($, dataOf(appending.rows[0]))).toEqual(["◆ dotman-rewrite  6/10 · ✓ #6 · ◐ #9 · /tasklist"]);
  expect(appending.rows).toHaveLength(2);
});

test("a turn that changes a run this conversation never took on, as another session's, appends nothing", async ($, on) => {
  const { w, appending } = setup(on);
  put(w, ...SEEDED);
  await start($);
  await turn($, () => put(w, { id: "6", status: "completed" }, { id: "9", status: "in_progress" }));
  expect(appending.rows).toEqual([]);
});

test("a subagent's turn appends nothing", async ($, on) => {
  const { w, appending } = setup(on);
  put(w, ...SEEDED);
  await start($);
  await turn($, () => put(w, { id: "9", status: "in_progress" }), "agent-1");
  expect(appending.rows).toEqual([]);
});

const finishFinal = async ($: Engine, w: World) => {
  put(w, { id: "10", status: "completed", metadata: { final: true } });
  await update($, "10");
};

test("the turn that completes the final task says final done in the row's text", async ($, on) => {
  const { w, appending } = setup(on);
  put(w, ...SEEDED.map((task) => (task.id === "10" ? task : { id: task.id, status: "completed" })));
  await start($);
  await turn($, () => finishFinal($, w));
  expect(appending.rows.map((row) => row.content)).toEqual([[{ type: "text", text: "◆ dotman-rewrite  10/10 · ◆ final done · /tasklist" }]]);
});

const spent = (on: On) => {
  const session = { usd: 1 };
  on("session.usage", () => ({ value: { cost: { usd: session.usd }, rateLimits: [] } }) as never);
  return session;
};

const spawned = (on: On) => {
  let count = 0;
  on("agent.spawn", () => ({ model: "claude-sonnet-5-5", agentId: `a-${++count}` }));
};

const spawn = ($: Engine) =>
  $.agent.spawn({ tool_use_id: "toolu_1", prompt: "Go.", description: "Port", subagentType: "oh-my-claudeagent:executor", provider: { plugin: "oh-my-claudeagent", tier: "user" }, parentModel: "claude-opus-5-5", background: true, fork: false });

const check = (type: string, exit_code: number, timestamp: string) => ({ type, command: `just ${type}`, exit_code, output_snippet: "", timestamp });

// A run of two tasks in a row, one given up on, and the final task.
const PLAN: readonly Fields[] = [
  { id: "1" },
  { id: "2", blockedBy: ["1"] },
  { id: "3", metadata: { blocked: "no git" } },
  { id: "4", blockedBy: ["2"], metadata: { final: true } },
];

const PLAN_DONE: readonly Fields[] = [
  { id: "1", status: "completed" },
  { id: "2", status: "completed", blockedBy: ["1"] },
  { id: "4", status: "completed", blockedBy: ["2"], metadata: { final: true } },
];

test("the row that says the run is done keeps its receipt, counted from the turn that first started one of its tasks", async ($, on) => {
  const { w, appending } = setup(on);
  const session = spent(on);
  spawned(on);
  await start($);
  await spawn($);
  await w.clock.advance(1000);
  await turn($, async () => {
    put(w, ...PLAN, { id: "1", status: "in_progress" });
    await create($);
  });
  await w.clock.advance(90_000);
  await spawn($);
  write(
    w,
    LEDGER,
    JSON.stringify({
      entries: [
        check("build", 0, "2026-10-02T11:59:00Z"),
        check("test", 0, "2026-10-02T12:00:30Z"),
        check("test", 1, "2026-10-02T12:00:40Z"),
        check("lint", 0, "2026-10-02T12:00:50Z"),
        check("final_verification", 0, "2026-10-02T12:01:00Z"),
      ],
    }),
  );
  session.usd = 1.75;
  await turn($, async () => {
    put(w, ...PLAN_DONE);
    await update($, "4");
  });

  expect(appending.rows.map((row) => (row.data as { receipt?: unknown }).receipt)).toEqual([
    undefined,
    { stages: [1, 1], blocked: 1, checks: { passed: 2, failed: 1 }, agents: 1, durationMs: 90_000, costUsd: 0.75 },
  ]);
});

test("completing the final task hands the model the run's figures, once and in the main conversation only", async ($, on) => {
  const { w, appending } = setup(on, {}, { success: true, statusChange: { from: "in_progress", to: "completed" } });
  const session = spent(on);
  await start($);
  await turn($, async () => {
    put(w, ...PLAN, { id: "1", status: "in_progress" });
    await create($);
  });
  await w.clock.advance(90_000);
  write(w, LEDGER, JSON.stringify({ entries: [check("test", 0, "2026-10-02T12:00:30Z"), check("lint", 1, "2026-10-02T12:00:40Z")] }));
  session.usd = 1.75;
  await turn($, async () => {
    put(w, { id: "1", status: "completed" });
    expect((await update($, "1")).context).toBeUndefined();
    put(w, ...PLAN_DONE);
    expect((await $.tool.call({ tool: "TaskUpdate", taskId: "4", agentId: "a-1" })).context).toBeUndefined();
    const { context = [] } = await update($, "4");
    expect(context).toHaveLength(1);
    expect(context[0]?.split("\n")[0]).toBe("[RUN COMPLETE] dotman-rewrite: 3 tasks · 1 blocked · 1 check passed, 1 failed on the way · 1m30s · ~$0.75");
    await w.clock.advance(20_000);
    session.usd = 1.9;
  });
  // The report took more time and money, and the card still repeats what the model was handed.
  expect((dataOf(appending.rows[1]) as { receipt?: unknown } | undefined)?.receipt).toEqual({ stages: [1, 1], blocked: 1, checks: { passed: 1, failed: 1 }, agents: 0, durationMs: 90_000, costUsd: 0.75 });
});

test("a final task still closed as blocked hands the model nothing", async ($, on) => {
  const { w } = setup(on, {}, { success: true, statusChange: { from: "pending", to: "completed" } });
  put(w, ...PLAN_DONE, { id: "4", status: "completed", metadata: { final: true, blocked: "no verdict" } });
  await start($);
  await turn($, async () => {
    expect((await update($, "4")).context).toBeUndefined();
  });
});

test("a final task completed again, or refused, hands the model nothing", async ($, on) => {
  const answers: Record<string, unknown>[] = [{ success: true, statusChange: { from: "completed", to: "completed" } }, { success: false, error: "no verdict" }];
  const { w } = setup(on, {}, () => answers.shift() ?? {});
  put(w, ...PLAN_DONE);
  await start($);
  await turn($, async () => {
    expect((await update($, "4")).context).toBeUndefined();
    expect((await update($, "4")).context).toBeUndefined();
  });
});

test("a run already under way when this process first saw it keeps a receipt without what it took", async ($, on) => {
  const { w, appending } = setup(on);
  put(w, ...PLAN, { id: "1", status: "completed" });
  await start($);
  await turn($, async () => {
    put(w, ...PLAN_DONE);
    await update($, "4");
  });
  expect((dataOf(appending.rows[0]) as { receipt?: unknown } | undefined)?.receipt).toEqual({ stages: [1, 1], blocked: 1, checks: null, agents: null, durationMs: null, costUsd: null });
});

test("one turn that finishes a run and moves another on appends a row for each", async ($, on) => {
  const { w, appending } = setup(on);
  const beta = { run: "beta-run" };
  put(w, ...PLAN, { id: "7", metadata: beta }, { id: "8", blockedBy: ["7"], metadata: { ...beta, final: true } });
  await start($);
  await turn($, async () => {
    put(w, { id: "1", status: "in_progress" }, { id: "7", status: "completed", metadata: beta }, { id: "8", status: "completed", metadata: { ...beta, final: true } });
    await update($, "1");
    await update($, "8");
  });
  const rows = appending.rows.map((row) => row.data as { summary: { name: string }; receipt?: unknown });
  expect(rows.map(({ summary, receipt }) => [summary.name, receipt !== undefined])).toEqual([[RUN, false], ["beta-run", true]]);
});

test("a session whose cost cannot be read keeps a receipt without one, and says why", async ($, on) => {
  on("session.usage", () => ({ deny: "no usage here" }));
  const { w, appending } = setup(on);
  put(w, ...PLAN);
  await start($);
  await turn($, async () => {
    put(w, ...PLAN_DONE);
    await update($, "4");
  });

  expect((dataOf(appending.rows[0]) as { receipt?: unknown } | undefined)?.receipt).toEqual({ stages: [1, 1], blocked: 1, checks: { passed: 0, failed: 0 }, agents: 0, durationMs: 0, costUsd: null });
  expect(w.logs).toContain("task-rows: cannot read the session's cost: no usage here");
});

const RECEIPT = { stages: [2, 3], blocked: 1, checks: { passed: 4, failed: 0 }, agents: 3, durationMs: 754_000, costUsd: 1.5 };
const finished = (receipt: unknown) => ({
  summary: { name: RUN, done: 6, total: 7, running: [], blocked: ["3"], isOpen: false },
  changes: { created: 0, completed: [], started: [], blocked: [], isFinalDone: true },
  receipt,
});

async function cardOf($: Engine, columns = 120, data: unknown = finished(RECEIPT)) {
  const props = { text: "plain text", data };
  const mounted = await $.ui.mount({ plugin: PLUGIN, surface: "terminal", component: "Placed", requestId: "row:t-1", viewport: { columns, rows: 40 }, props: { id: JSON.stringify(props), plugin: PLUGIN } });
  const card = nodeByKey(await mounted.drawn(), "omca-receipt");
  await mounted.unmount();
  const parts = childrenOf(card ?? { type: "Box" }) as Node[];
  const words = parts.at(-1) ?? { type: "Box" };
  return { card, face: parts.length === 2 ? parts[0] : undefined, cells: words.props?.["width"], rows: childrenOf(words).map(textOf) };
}

test("a finished run draws a card from its row's data alone: the name, the plan as a full bar, then what it took", { plugins: [DRAW] }, async ($, on) => {
  setup(on);
  await start($);
  const { card, face, cells, rows } = await cardOf($);
  expect([card?.props?.["width"], card?.props?.["borderStyle"], card?.props?.["borderColor"]]).toEqual([96, "round", "planMode"]);
  expect([face?.type, face?.props?.["key"]]).toEqual(["Image", "omca-receipt-face"]);
  expect(rows).toEqual([
    `${RUN}${" ".repeat(Number(cells) - RUN.length - "✓ finished".length)}✓ finished`,
    "▆▆▆▆▆▆ ▆▆▆▆▆▆  ▆▆▆▆▆▆ ▆▆▆▆▆▆ ▆▆▆▆▆▆  ◆",
    "6 tasks · 1 blocked · 4 checks passed · 3 agents · 12m34s · ~$1.50",
  ]);
});

test("the card narrows with the terminal, and leaves the face out where the facts would get under 40 cells", { plugins: [DRAW] }, async ($, on) => {
  setup(on);
  await start($);
  for (const [columns, width, hasFace] of [
    [200, 96, true],
    [80, 77, true],
    [44, 41, false],
    [30, 27, false],
  ] as const) {
    const { card, face, cells, rows } = await cardOf($, columns);
    expect([columns, card?.props?.["width"], face !== undefined]).toEqual([columns, width, hasFace]);
    for (const row of rows) expect(displayWidth(row)).toBeLessThanOrEqual(Number(cells));
    // Facts too long for one row wrap, so the last of them, the cost, is always there to read.
    expect(rows.at(-1)).toMatch(/~\$1\.50$/);
  }
});

test("a screen reader gets the card in words, with no bar and no face", { plugins: [DRAW] }, async ($, on) => {
  on("session.info", () => ({ value: { transcriptPath: "", isScreenReader: true } as never }));
  setup(on);
  await start($);
  const { face, rows } = await cardOf($);
  expect(face).toBeUndefined();
  expect(rows[0]).toMatch(/^dotman-rewrite .* finished$/);
  expect(rows[1]).toMatch(/^6 tasks · 1 blocked · 4 checks passed/);
  expect(rows).toHaveLength(2);
});

test("the ASCII tier draws the card in ASCII, with no face", { plugins: [DRAW] }, async ($, on) => {
  setup(on, { OMCA_GLYPHS: "ascii" });
  await start($);
  const { card, face, rows } = await cardOf($);
  expect(card?.props?.["borderStyle"]).toBe("classic");
  expect(face).toBeUndefined();
  expect(rows[1]).toBe("###### ######  ###### ###### ######  =");
  for (const row of rows) expect(isAscii(row)).toBe(true);
});

test("a terminal that draws no pictures gets the card without a face, once a probe has said so", { plugins: [DRAW] }, async ($, on) => {
  const { w } = setup(on);
  w.blitDeny = "the Image draws its alt";
  await start($);
  expect((await cardOf($)).face?.type).toBe("Image");
  await w.clock.advance(300);
  expect((await cardOf($)).face).toBeUndefined();
});

test("a row whose receipt has the wrong shape is drawn as its change line", { plugins: [DRAW] }, async ($, on) => {
  setup(on);
  await start($);
  for (const receipt of [
    undefined,
    null,
    "text",
    {},
    { ...RECEIPT, stages: 5 },
    { ...RECEIPT, stages: [1, -1] },
    { ...RECEIPT, blocked: "1" },
    { ...RECEIPT, checks: { passed: 4 } },
    { ...RECEIPT, agents: "3" },
    { ...RECEIPT, durationMs: -1 },
    { ...RECEIPT, costUsd: "1.5" },
  ]) {
    expect(await rowOf($, finished(receipt))).toEqual(["◆ dotman-rewrite  6/7 · ◆ final done · /tasklist"]);
  }
});

test("the row keeps every part at 200 columns and drops whole parts from the end as it narrows", { plugins: [DRAW] }, async ($, on) => {
  const { w, appending } = setup(on);
  await start($);
  await turn($, async () => {
    put(
      w,
      ...Array.from({ length: 26 }, (_, index) => ({ id: String(index + 1), status: index < 5 ? "completed" : index < 7 ? "in_progress" : "pending" })),
      { id: "8", status: "in_progress", metadata: { blocked: "no git" } },
      { id: "27", metadata: { final: true } },
    );
    await create($);
  });
  const data = dataOf(appending.rows[0]);
  expect(appending.rows[0]?.content).toEqual([
    { type: "text", text: "◆ dotman-rewrite  5/27 · +27 tasks · ✓ #1 #2 #3 +2 · ◐ #6 #7 · ⊗ #8 blocked · /tasklist" },
  ]);
  expect(await rowOf($, data, 200)).toEqual(["◆ dotman-rewrite  5/27 · +27 tasks · ✓ #1 #2 #3 +2 · ◐ #6 #7 · ⊗ #8 blocked · /tasklist"]);
  const narrow = (await rowOf($, data, 80))[0] ?? "";
  expect(narrow).toBe("◆ dotman-rewrite  5/27 · +27 tasks · ✓ #1 #2 #3 +2 · ◐ #6 #7 · ⊗ #8 blocked");
  expect(await rowOf($, data, 60)).toEqual(["◆ dotman-rewrite  5/27 · +27 tasks · ✓ #1 #2 #3 +2"]);
  expect(displayWidth(narrow)).toBeLessThanOrEqual(80);
});

const VALID = {
  summary: { name: RUN, done: 1, total: 2, running: [], blocked: [], isOpen: true },
  changes: { created: 0, completed: ["1"], started: [], blocked: [], isFinalDone: false },
};

test("a row whose data has the wrong shape is passed on, drawing nothing of OMCA's", { plugins: [DRAW] }, async ($, on) => {
  setup(on);
  await start($);
  expect(await rowOf($, VALID)).toEqual(["◆ dotman-rewrite  1/2 · ✓ #1 · /tasklist"]);
  for (const data of [
    undefined,
    null,
    "text",
    [],
    {},
    { summary: VALID.summary },
    { summary: { ...VALID.summary, done: "1" }, changes: VALID.changes },
    { summary: { ...VALID.summary, running: [1] }, changes: VALID.changes },
    { summary: { ...VALID.summary, isOpen: "yes" }, changes: VALID.changes },
    { summary: VALID.summary, changes: { ...VALID.changes, created: -1 } },
    { summary: VALID.summary, changes: { ...VALID.changes, completed: "1" } },
    { summary: VALID.summary, changes: { ...VALID.changes, isFinalDone: 0 } },
    { summary: null, changes: VALID.changes },
  ]) {
    expect(await rowOf($, data)).toEqual([]);
  }
});

test("a remote surface is passed on, drawing nothing of OMCA's", { plugins: [DRAW] }, async ($, on) => {
  setup(on);
  await start($);
  expect(await rowOf($, VALID, 120, "desktop")).toEqual([]);
  expect(await rowOf($, finished(RECEIPT), 120, "desktop")).toEqual([]);
});

test("a refused append is logged and the turn goes on", async ($, on) => {
  const { w, appending } = setup(on);
  await start($);
  appending.deny = "a plugin above refused it";
  await turn($, async () => {
    put(w, { id: "1" });
    await create($);
  });
  expect(w.logs.some((line) => line.includes("task-rows: the row was refused: a plugin above refused it"))).toBe(true);
});

test("while a run is open the band shows its line and a button that fills the prompt with /tasklist", async ($, on) => {
  const { w, fills } = setup(on);
  put(w, ...SEEDED);
  await start($);
  await update($, "9");
  await turn($);
  const mounted = await band($);
  const drawn = await mounted.drawn();
  expect(spreadRows(drawn)[0]).toBe("◆ dotman-rewrite ━━━━━━━━━━──── 5/10 · ◐ #6 #7 · ⊗ 1");
  expect((await mounted.findAll({ type: "Button" })).map((button) => textOf(button))).toEqual(["1: Task list"]);
  await mounted.press({ key: "task-list" });
  expect(fills).toEqual(["/tasklist"]);
  await mounted.unmount();

  const agent = await band($, 120, { agentId: "a1" });
  expect(spreadRows(await agent.drawn())[0]).toBe("◆ dotman-rewrite ━━━━━━━━━━──── 5/10 · ◐ #6 #7 · ⊗ 1");
  expect(await agent.findAll({ type: "Button" })).toEqual([]);
  await agent.unmount();

  const narrow = await band($, 31);
  expect(spreadRows(await narrow.drawn())[0]).toBe("◆ dotman-rewrite 5/10 · ⊗ 1");
  await narrow.unmount();
});

test("the band follows the run this conversation took on, past another run left open on the list", async ($, on) => {
  const { w } = setup(on);
  put(w, ...SEEDED);
  write(w, `${LIST}/11.json`, JSON.stringify({ id: "11", subject: "Task 11", description: "", activeForm: "", status: "pending", blocks: [], blockedBy: [], metadata: { run: "other-run" } }));
  await start($);
  await update($, "11");
  await turn($);
  const mounted = await band($);
  expect(spreadRows(await mounted.drawn())[0]).toBe("◆ other-run ────────────── 0/1");
  await mounted.unmount();
});

test("a task call that failed takes no run on, as one refused on another session's run", async ($, on) => {
  on("tool.call", { tool: "TaskUpdate" }, () => ({ result: "Task not found", text: "Task not found", isError: true }) as never);
  const { w } = setup(on);
  put(w, ...SEEDED);
  await start($);
  await update($, "9");
  await turn($);
  const mounted = await band($);
  expect(textOf(await mounted.drawn())).not.toContain(RUN);
  await mounted.unmount();
});

test("the band counts the tasks running in no run, and none of another session's run", async ($, on) => {
  const { w } = setup(on);
  put(w, ...SEEDED, { id: "11", status: "in_progress", metadata: { run: "" } }, { id: "12", metadata: { run: "" } }, { id: "13", status: "in_progress", metadata: { run: "theirs" } });
  await start($);
  await turn($, async () => {
    await update($, "6");
  });
  const mounted = await band($);
  expect(textOf(await mounted.drawn())).toContain("5/10 · ◐ #6 #7 · ⊗ 1 · +1 running");
  await mounted.unmount();
});

test("with no open run the band draws no run line and offers no task list", async ($, on) => {
  const { w } = setup(on);
  put(w, ...SEEDED.map((task) => ({ ...task, status: "completed", metadata: task.id === "10" ? { final: true } : {} })));
  await start($);
  await turn($);
  const mounted = await band($);
  expect(textOf(await mounted.drawn())).not.toContain(RUN);
  expect(await mounted.findAll({ type: "Button" })).toEqual([]);
  await mounted.unmount();
});

for (const [tier, line] of [
  ["ascii", "= dotman-rewrite ==========---- 5/10 - ~ #6 #7 - % 1"],
  ["nerd", "\u{f11e} dotman-rewrite ━━━━━━━━━━──── 5/10 · \u{f042} #6 #7 · \u{f05e} 1"],
] as const) {
  test(`the ${tier} tier draws the band line in its own marks`, async ($, on) => {
    const { w } = setup(on, { OMCA_GLYPHS: tier });
    put(w, ...SEEDED);
    await start($);
    await update($, "9");
    const mounted = await band($);
    expect(spreadRows(await mounted.drawn())[0]).toBe(line);
    await mounted.unmount();
  });
}

test("showBand false hides the run line too", { options: { showBand: false } }, async ($, on) => {
  const { w } = setup(on);
  put(w, ...SEEDED);
  await start($);
  await turn($);
  const mounted = await band($);
  expect(textOf(await mounted.drawn())).not.toContain(RUN);
  await mounted.unmount();
});
