import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync, symlinkSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { command } from "./commands.ts";
import { hook } from "./hook.ts";
import { withSlowGit } from "../../tests/fixtures/slow-git.ts";
import { owner, read, type Owner } from "./state.ts";
import { until } from "../../tests/fixtures/until.ts";
import { gitLimit } from "../tree-stamp.ts";

// A loaded machine can exceed the 3 s the product gives git before it goes without a stamp.
gitLimit.ms = 60_000;

let o: Owner;
const disabled = process.env.OMCA_DISABLED_HOOKS;
afterEach(() => {
  if (disabled === undefined) delete process.env.OMCA_DISABLED_HOOKS;
  else process.env.OMCA_DISABLED_HOOKS = disabled;
});
beforeEach(() => {
  delete process.env.OMCA_DISABLED_HOOKS;
  const dir = mkdtempSync(join(tmpdir(), "omca-codex-"));
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd: dir }).exitCode).toBe(0);
  o = owner(dir, "root", "root");
});
afterEach(() => rmSync(o.root, { recursive: true, force: true }));
const run = (...args: string[]) => command(o, args);
const event = (hook_event_name: string, data = {}) => hook({ hook_event_name, session_id: o.session, cwd: o.root, ...data });
const current = () => read(o).runs.at(-1);
const passingTest = 'import { test } from "bun:test"; test("fixture", () => {});';

test("status is passive and ownership cannot cross threads", async () => {
  await run("status");
  await event("SessionStart");
  expect(existsSync(join(o.root, ".omca"))).toBe(false);
  await expect(command({ ...o, thread: "child" }, ["start", "x", "y"])).rejects.toThrow("coordinator");
  await run("start", "test", "work");
  expect(() => read({ ...o, thread: "child" })).toThrow("foreign");
  expect(await event("Stop", { agent_id: "child" })).toEqual({});
  expect(read(owner(o.root, "other", "other")).runs).toHaveLength(0);
});

test("atomic starts, dependencies, pause and bounded continuation", async () => {
  const starts = await Promise.allSettled([run("start", "a", "one", "two"), run("start", "b", "one", "two")]);
  expect(starts.filter((s) => s.status === "fulfilled")).toHaveLength(1);
  await run("needs", "2", "1");
  await expect(run("needs", "1", "2")).rejects.toThrow("precede");
  await expect(run("begin", "2")).rejects.toThrow("dependency");
  for (let i = 0; i < 3; i++) expect((await event("Stop")).decision).toBe("block");
  expect(await event("Stop")).toEqual({});
  expect(current()?.phase).toBe("paused");
  await run("resume");
  await event("UserPromptSubmit", { prompt: "stop" });
  expect(current()?.phase).toBe("paused");
});

test("a newer failure or an edit invalidates the check, blocked work remains partial", async () => {
  const file = join(o.root, "fixture.test.ts");
  writeFileSync(file, passingTest);
  await run("start", "a", "one", "two");
  await run("begin", "1");
  await run("done", "1", "tested");
  await run("block", "2", "missing input");
  await expect(run("finish", "early")).rejects.toThrow("passing");
  await run("check", "bun");
  writeFileSync(file, "process.exit(1);");
  await expect(run("finish", "stale")).rejects.toThrow("passing");
  await expect(run("check", "bun")).rejects.toThrow("exited");
  expect(await run("status")).toMatchObject({ evidence: "historical or missing" });
  writeFileSync(file, passingTest);
  await expect(run("finish", "old")).rejects.toThrow("passing");
  await run("check", "bun");
  await run("finish", "reviewed");
  expect(current()?.phase).toBe("partial");
  await run("start", "new", "one");
  expect(read(o).runs).toHaveLength(2);
});

test("invalid state and symlinks are refused", async () => {
  const dir = join(o.root, ".omca/state/codex");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "root.json"), "{}");
  await expect(run("start", "x", "y")).rejects.toThrow("Invalid");
  if (process.platform !== "win32") {
    symlinkSync(o.root, join(dir, "other.json"));
    expect(() => read(owner(o.root, "other", "other"))).toThrow("symlink");
  }
});

test("shell guard denies and never grants", async () => {
  const guard = (command: string) => event("PreToolUse", { tool_name: "Bash", tool_input: { command } });
  expect(await guard("git status")).toEqual({});
  expect(await guard("git commit --no-verify")).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
});

test("interrupt pauses, a fork has no ownership, abandonment retains gaps", async () => {
  await run("start", "review", "one");
  await event("Interrupt");
  expect(current()?.phase).toBe("paused");
  expect(await event("Stop")).toEqual({});
  expect(await event("SessionStart", { session_id: "fork", source: "fork" })).toMatchObject({
    hookSpecificOutput: { additionalContext: expect.stringContaining("idle") },
  });
  await run("resume");
  const id = current()!.id;
  await run("abandon", "missing prerequisite");
  await run("start", "next", "two");
  expect(await run("compare", id)).toMatchObject([{ gaps: [{ state: "blocked" }] }, { gaps: [{ state: "pending" }] }]);
});

test("the footer is passive and follows the displayed workspace and thread", async () => {
  const { footer } = await import("./footer.ts");
  const render = (id: string) => footer({ "com.openai/codex-statusline-state": {
    app: { ui_extensions_version: 1 },
    account: { rate_limits: [{ limit_id: "codex", primary_limit: { window_minutes: 300, used_percent: 92 } }] },
    thread: { id, workspace: { cwd: o.root }, model: { display_name: "fixture" }, usage: { context: { used_percentage: 9 } } },
  } });
  const labels = (id: string) => JSON.stringify(render(id));
  expect(render("root")?.type).toBe("col");
  expect(render("root")?.children).toHaveLength(3);
  expect(labels("root")).not.toContain("idle");
  expect(labels("root")).toContain("fixture");
  expect(labels("root")).toContain("9%");
  expect(labels("root")).toContain("92%");
  expect(labels("root")).toContain('"color":"red"');
  expect(existsSync(join(o.root, ".omca"))).toBe(false);
  await run("start", "demo", "private title");
  expect(labels("root")).toContain("running");
  expect(labels("root")).toContain("0/1");
  expect(labels("root")).not.toContain("private title");
  expect(labels("other")).not.toContain("running");
  expect(footer({ "com.openai/codex-statusline-state": {
    thread: { id: "root", workspace: { cwd: o.root } },
  } })?.type).toBe("row");
  expect(footer({})).toBeNull();
});

test("natural-language routing selects a workflow without creating state or leaking prompts", async () => {
  for (const [prompt, route] of [
    ["Could you please plan this migration", "plan"], ["Review this plan in detail", "review"],
    ["Implement the plan.", "start-work"], ["Prepare a handoff", "handoff"], ["Diagnose OMCA", "setup"],
    ["Fix the parser", "work request"],
  ]) {
    const output = JSON.stringify(await event("UserPromptSubmit", { prompt: prompt + "\nprivate marker" }));
    expect(output).toContain(route!);
    expect(output).not.toContain("private marker");
  }
  for (const prompt of ["continue", "Don't implement the plan", "Explain how to start work", "> implement the plan",
    "Implement the plan without editing files", "What does plan mode mean?", "Hello", "$oh-my-codex-agent:plan"]) {
    expect(await event("UserPromptSubmit", { prompt })).toEqual({});
  }
  expect(await event("UserPromptSubmit", { agent_id: "child", prompt: "Implement the plan" })).toEqual({});
  expect(existsSync(join(o.root, ".omca"))).toBe(false);
});

test("review-only prompts route when idle and never resume a paused run", async () => {
  const review = () => event("UserPromptSubmit", { prompt: "Review this PR only." });
  expect(JSON.stringify(await review())).toContain("detected review");
  expect(await event("UserPromptSubmit", { prompt: "Implement the plan.\nCancel the run." })).toEqual({});
  await run("start", "demo", "one");
  await review();
  expect(current()?.phase).toBe("paused");
  expect(await event("Stop")).toEqual({});
  expect(JSON.stringify(await review())).toContain("detected review");
  expect(current()?.phase).toBe("paused");
  await run("abandon", "stop");
  expect(JSON.stringify(await review())).toContain("detected review");
});

test("continuation guidance respects real session state and the intent switch", async () => {
  await run("start", "demo", "work");
  await event("UserPromptSubmit", { prompt: "please pause the run" });
  expect(current()?.phase).toBe("paused");
  expect(JSON.stringify(await event("UserPromptSubmit", { prompt: "keep going" }))).toContain("start-work");
  expect(current()?.phase).toBe("paused");
  process.env.OMCA_DISABLED_HOOKS = "intent";
  expect(await event("UserPromptSubmit", { prompt: "review this" })).toEqual({});
});

test("chat shows only real progress and ready tasks, without copying private task text", async () => {
  const { progress } = await import("./chat.ts");
  await run("start", "demo", "private first", "private second", "private third", "private fourth");
  await run("needs", "2", "1");
  await run("begin", "1");
  await run("block", "3", "private reason");
  const output = progress(current());
  expect(output).toContain("In progress · #1");
  expect(output).toContain("Blocked · #3");
  expect(output).toContain("Ready · #4");
  expect(output).not.toContain("private");
  expect(JSON.stringify(await event("SessionStart"))).toContain("Group related tool results");
  process.env.OMCA_DISABLED_HOOKS = "chat";
  expect(JSON.stringify(await event("SessionStart"))).not.toContain("Group related tool results");
});

test.each(["Cancel the run, please.", "Review this change.\nPause the run.", "Review this change only. Do not continue implementation.", "Don't resume work."])("pause takes precedence over routing for %s", async (prompt) => {
  await run("start", "demo", "first", "second");
  await run("begin", "1");
  await run("done", "1", "checked");
  await event("UserPromptSubmit", { prompt });
  expect(await event("Stop")).toEqual({});
  expect(current()?.phase).toBe("paused");
  await run("abandon", "cancelled");
  expect(current()?.tasks.map((t) => t.state)).toEqual(["done", "blocked"]);
  await run("start", "new", "work");
});

test("quoted examples, fenced commands and negated pauses leave the run armed", async () => {
  await run("start", "demo", "work");
  for (const prompt of ["Do not cancel the run.", "Don't pause.", "Explain \"Stop. Cancel the run.\"", "> Pause the run.", "Review this:\n~~~\nStop\n~~~", "Test `pause` handling"]) {
    await event("UserPromptSubmit", { prompt });
    expect(current()?.phase).toBe("running");
  }
});

test("a missing executable prevents completion but allows a retry", async () => {
  await run("start", "demo", "one");
  await run("begin", "1");
  await run("done", "1", "checked");
  const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "run.ts"), "check", "lint"], {
    cwd: o.root, env: { ...process.env, PATH: o.root, CODEX_SESSION_ID: o.session, CODEX_THREAD_ID: o.thread },
  });
  expect(result.exitCode).toBe(1);
  expect(current()?.checks.at(-1)?.code).toBe("unavailable");
  await expect(run("finish", "review")).rejects.toThrow("passing");
  writeFileSync(join(o.root, "fixture.test.ts"), passingTest);
  await run("check", "bun");
  expect(current()?.checks.map((c) => c.code)).toEqual(["unavailable", 0]);
});

test("an unresolved check excludes competitors and records its exit even across pause", async () => {
  writeFileSync(join(o.root, "fixture.test.ts"), `
    const state = Bun.file(".omca/state/codex/root.json");
    while ((await state.json()).runs[0].phase !== "paused") await Bun.sleep(10);
    process.exit(1);
  `);
  await run("start", "demo", "one");
  await run("begin", "1");
  await run("done", "1", "checked");
  const slow = run("check", "bun").catch((error: Error) => error);
  await until("the check to be recorded", () => current()?.checks.length);
  await expect(run("check", "lint")).rejects.toThrow("unresolved");
  await expect(run("finish", "review")).rejects.toThrow("unresolved");
  await run("pause");
  expect(await slow).toBeInstanceOf(Error);
  expect(current()?.checks.map((c) => c.code)).toEqual([1]);
  await run("resume");
  await expect(run("finish", "review")).rejects.toThrow("passing");
});

test("stock checklist drives the work footer without arming continuation", async () => {
  const home = process.env.CODEX_HOME;
  const scratch = mkdtempSync(join(tmpdir(), "omca-snapshot-"));
  try {
    const homeLink = join(o.root, "codex-home");
    if (process.platform !== "win32") symlinkSync(scratch, homeLink);
    process.env.CODEX_HOME = process.platform === "win32" ? scratch : homeLink;
    const { snapshot } = await import("./progress.ts");
    const { describe, checklist } = await import("./activity.ts");
    const { footer } = await import("./footer.ts");
    const display = () => JSON.stringify(footer({ "com.openai/codex-statusline-state": {
      app: { ui_extensions_version: 1 }, thread: { id: o.thread, workspace: { cwd: o.root }, model: { display_name: "fixture" } },
    } }));
    const plan = [{ step: "#1 Inspect", status: "in_progress" }, { step: "#2 [blocked] Test [after #1]", status: "pending" }];
    const update = { turn_id: "t", tool_name: "update_plan", tool_use_id: "a", tool_input: { plan }, tool_response: "Plan updated" };
    await event("UserPromptSubmit", { turn_id: "t", prompt: "Review this change only. private" });
    await event("PreToolUse", update);
    await event("PreToolUse", { ...update, tool_use_id: "b" });
    await event("PostToolUse", update);
    expect(snapshot(o)?.steps).toHaveLength(0);
    await event("PostToolUse", { ...update, tool_use_id: "b" });
    const revision = snapshot(o)?.revision;
    await event("PostToolUse", { ...update, tool_use_id: "b" });
    expect(snapshot(o)?.revision).toBe(revision);
    expect(display()).toContain("#1 Inspect");
    expect(display()).toContain("1 blocked");
    await event("SubagentStart", { turn_id: "child", agent_id: "a", agent_type: "reviewer" });
    expect(display()).toContain("reviewer");
    await event("SubagentStop", { turn_id: "child", agent_id: "a", last_assistant_message: "private" });
    expect(display()).not.toContain("reviewer");
    await event("PostToolUse", { turn_id: "t", tool_name: "Bash", tool_input: { command: "private" }, tool_response: { exit_code: 2, output: "private" } });
    expect(display()).toContain("Shell exit 2");
    expect(JSON.stringify(snapshot(o))).not.toContain("private");
    expect(await event("Stop", { turn_id: "t" })).toEqual({});
    await event("PostToolUse", { ...update, tool_use_id: "late" });
    expect(display()).not.toContain("Inspect");
    expect(describe(snapshot(o))).toContain("Inspect");
    expect(snapshot({ ...o, session: "fork", thread: "fork" })).toBeUndefined();
    expect(snapshot({ ...o, root: scratch })).toBeUndefined();
    expect(existsSync(join(o.root, ".omca"))).toBe(false);
    expect(() => checklist(plan.slice().reverse())).toThrow("Dependencies");
    expect(() => checklist([{ step: "#1 Test [after #1]", status: "pending" }])).toThrow("Dependencies");
    expect(checklist([{ step: "#2 Test", status: "pending" }, { step: "#1 Inspect", status: "pending" }]).map((t) => t.id)).toEqual([2, 1]);
    await event("UserPromptSubmit", { turn_id: "new", prompt: "Move task 2 up" });
    await expect(run("track", JSON.stringify(plan.slice().reverse()))).rejects.toThrow("Dependencies");
    await run("track", JSON.stringify(plan));
    expect(current()).toBeUndefined();
    await event("Interrupt", { turn_id: "new" });
    expect(snapshot(o)?.active).toBe(false);
  } finally {
    if (home === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = home;
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("only a passing check after task resolution can finish the run", async () => {
  writeFileSync(join(o.root, "fixture.test.ts"), passingTest);
  await run("start", "demo", "one", "two");
  await run("check", "bun");
  await run("begin", "1");
  await run("done", "1", "verified");
  await run("block", "2", "missing input");
  await expect(run("finish", "too early")).rejects.toThrow("passing check");
  expect(await run("status")).toMatchObject({ evidence: "historical or missing" });
  await run("check", "bun");
  expect(await run("status")).toMatchObject({ evidence: "matching tree" });
  await run("finish", "reviewed");
  expect(await run("handoff")).toMatchObject({ evidence: "matching tree" });
  expect(current()?.phase).toBe("partial");
});

test("a git too slow to stamp leaves a passing check usable and says the code was not checked", async () => {
  const unchecked = "could not be checked against the code that passed, because git did not finish";
  const file = join(o.root, "fixture.test.ts");
  writeFileSync(file, passingTest);
  await run("start", "at the check", "one");
  await run("block", "1", "missing input");
  await expect(withSlowGit(() => run("finish", "no check ran"))).rejects.toThrow("passing check");
  writeFileSync(file, "process.exit(1);");
  await expect(withSlowGit(() => run("check", "bun"))).rejects.toThrow("exited");
  await expect(withSlowGit(() => run("finish", "the check failed"))).rejects.toThrow("passing check");
  writeFileSync(file, passingTest);
  await withSlowGit(() => run("check", "bun"));
  expect(current()?.checks.at(-1)).toMatchObject({ code: 0, tree: "", treeUnfinished: true });
  expect(await run("status")).toMatchObject({ evidence: "unchecked, because git did not finish" });
  expect(await run("finish", "reviewed")).toContain(unchecked);
  expect(current()?.phase).toBe("partial");

  await run("start", "at the finish", "one");
  await run("block", "1", "missing input");
  await run("check", "bun");
  expect(current()?.checks.at(-1)).not.toHaveProperty("treeUnfinished");
  expect(await withSlowGit(() => run("status"))).toMatchObject({ evidence: "unchecked, because git did not finish" });
  writeFileSync(file, `${passingTest}\n`);
  await expect(run("finish", "changed")).rejects.toThrow("passing check");
  expect(await withSlowGit(() => run("finish", "reviewed"))).toContain(unchecked);
});

test.each(["before", "after"])("a git too slow only %s the check still refuses code edited later", async (when) => {
  const file = join(o.root, "fixture.test.ts");
  const flag = join(tmpdir(), `omca-slow-${crypto.randomUUID()}`);
  const flip = when === "before" ? `rmSync(${JSON.stringify(flag)});` : `writeFileSync(${JSON.stringify(flag)}, "");`;
  writeFileSync(file, `import { rmSync, writeFileSync } from "node:fs";\n${flip}\n${passingTest}`);
  if (when === "before") writeFileSync(flag, "");
  try {
    await run("start", "one slow reading", "one");
    await run("block", "1", "missing input");
    await withSlowGit(() => run("check", "bun"), "add", flag);
    expect(current()?.checks.at(-1)).toMatchObject({ code: 0, tree: expect.stringMatching(/^[0-9a-f]{40}$/), treeUnfinished: true });
    expect(await run("status")).toMatchObject({ evidence: "unchecked, because git did not finish" });
    writeFileSync(file, `${passingTest}\n`);
    await expect(run("finish", "changed")).rejects.toThrow("passing check");
    writeFileSync(file, `import { rmSync, writeFileSync } from "node:fs";\n${flip}\n${passingTest}`);
    expect(await run("finish", "reviewed")).toContain("could not be checked against the code that passed");
  } finally {
    rmSync(flag, { force: true });
  }
});
