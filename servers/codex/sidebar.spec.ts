import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { command } from "./commands.ts";
import { footer } from "./footer.ts";
import { hook } from "./hook.ts";
import { file, progressBase, snapshot } from "./progress.ts";
import { sidebarPath } from "./sidebar.ts";
import { owner, read, type Owner } from "./state.ts";

const home = process.env.CODEX_HOME;
const disabled = process.env.OMCA_DISABLED_HOOKS;
let scratch: string;
let o: Owner;
beforeEach(() => {
  scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "omca-sidebar-")));
  process.env.CODEX_HOME = scratch;
  delete process.env.OMCA_DISABLED_HOOKS;
  const root = join(scratch, "work");
  mkdirSync(root);
  o = owner(root, "session", "session");
});
afterEach(() => {
  if (home === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = home;
  if (disabled === undefined) delete process.env.OMCA_DISABLED_HOOKS;
  else process.env.OMCA_DISABLED_HOOKS = disabled;
  rmSync(scratch, { recursive: true, force: true });
});

const event = (hook_event_name: string, data = {}) =>
  hook({ hook_event_name, cwd: o.root, session_id: o.session, turn_id: "turn", ...data });
const first = [{ step: "#1 Inspect", status: "in_progress" }, { step: "#2 Verify [after #1]", status: "pending" }];
const next = [{ step: "#1 Inspect", status: "completed" }, { step: "#2 Verify [after #1]", status: "in_progress" }];
const update = (tool_use_id: string, plan = first, extra = {}) => ({
  tool_use_id, tool_name: "update_plan", tool_input: { plan }, ...extra,
});
const document = () => readFileSync(sidebarPath(o)!, "utf8");
const display = () => JSON.stringify(footer({ "com.openai/codex-statusline-state": {
  config: { statusline_items: ["task-progress"] }, thread: { id: o.thread, workspace: { cwd: o.root } },
} }));

test.serial("only accepted multi-step plans request a sidebar, once across turns and edits", async () => {
  await event("UserPromptSubmit", { prompt: "private prompt" });
  await event("PreToolUse", update("a"));
  expect(sidebarPath(o)).toBeUndefined();
  const result = await event("PostToolUse", update("a"));
  const path = sidebarPath(o)!;
  expect(result).toMatchObject({ hookSpecificOutput: { hookEventName: "PostToolUse",
    additionalContext: expect.stringContaining(JSON.stringify({ target: { type: "file", path } })) } });
  expect(document()).toContain("0/2 done");
  expect(document()).toContain("**Enter** for live updates");
  expect(document()).toContain("after #1");
  expect(document()).not.toContain("private");
  expect(display()).toContain("#1 Inspect");
  const old = statSync(path);
  await event("PreToolUse", update("b", next));
  expect(await event("PostToolUse", update("b", next))).toEqual({});
  expect(sidebarPath(o)).toBe(path);
  if (process.platform !== "win32") expect(statSync(path).ino).not.toBe(old.ino);
  expect(display()).toContain("1/2");
  expect(display()).toContain("#2 Verify");
  expect(document()).toContain("1/2 done");
  expect(document()).toContain("#2 **Now**");
  const before = document();
  await event("PostToolUse", update("b"));
  await event("PostToolUse", update("late", first, { agent_id: "worker" }));
  await event("PreToolUse", update("c"));
  await event("PostToolUse", update("c"));
  expect(document()).toBe(before);
  await event("Interrupt");
  expect(document()).toContain("saved");
  expect(document()).not.toContain("**Now**");
  expect(display()).toBe("null");
  await event("UserPromptSubmit", { turn_id: "new" });
  expect(await event("PostToolUse", update("d", first, { turn_id: "new" }))).toEqual({});
  expect(document()).toContain("0/2 done");
  expect(existsSync(join(o.root, ".omca"))).toBe(false);
  expect(read(o).runs).toEqual([]);
});

test.serial("an open pane follows runner changes through pause and abandonment, then a fresh plan", async () => {
  await event("UserPromptSubmit");
  const run = (...args: string[]) => command(o, args);
  await run("start", "private title", "Build", "Test");
  await run("needs", "2", "1");
  await run("begin", "1");
  await event("PostToolUse", update("a"));
  expect(document()).toContain("**Now** ` Build `");
  expect(display()).toContain("#1 Build");
  expect(document()).not.toContain("Inspect");
  await run("done", "1", "private evidence");
  expect(document()).toContain("1/2 done");
  await run("pause");
  expect(document()).toContain("paused");
  expect(display()).toBe("null");
  await run("abandon", "private reason");
  expect(document()).toContain("partial · 1 blocked");
  expect(document()).not.toContain("private");
  await event("UserPromptSubmit", { turn_id: "fresh" });
  await event("PostToolUse", update("b", first, { turn_id: "fresh" }));
  expect(document()).toContain("Inspect");
  expect(document()).not.toContain("Build");
});

test.serial("parallel events serialize, titles stay literal and other threads and checkouts are isolated", async () => {
  const title = "x ` [link](https://example.org)\n# heading";
  const plan = [{ step: "#5 " + title, status: "completed" }, { step: "#3 [blocked] Wait [after #5]", status: "pending" }];
  const results = await Promise.all(["one", "two"].map((id) => event("PostToolUse", update(id, plan))));
  expect(results.filter((r) => r.hookSpecificOutput)).toHaveLength(1);
  expect(JSON.stringify(results)).not.toContain("example.org");
  await Promise.all(["a", "b"].map((agent_id) => event("SubagentStart", { agent_id, agent_type: "reviewer" + agent_id })));
  expect(document()).toContain("reviewera");
  expect(document()).toContain("reviewerb");
  expect(document()).toContain("`` x ` [link](https://example.org) # heading ``");
  expect(document()).toContain("#3 **Blocked**");
  expect(document()).toContain("after #5");
  expect(sidebarPath(owner(o.root, "fork", "fork"))).toBeUndefined();
  expect(sidebarPath({ ...o, root: scratch })).toBeUndefined();
  await event("Stop");
  expect(document()).not.toContain("Active agents");
});

test.serial("malformed progress leaves selected footer fields visible", async () => {
  await event("PostToolUse", update("a"));
  writeFileSync(file(o), JSON.stringify({ ...snapshot(o), seen: [null] }));
  const rendered = footer({ "com.openai/codex-statusline-state": {
    config: { statusline_items: ["model"] },
    thread: { id: o.thread, workspace: { cwd: o.root }, model: { display_name: "Example" } },
  } });
  expect(JSON.stringify(rendered)).toContain("Example");
  expect(snapshot(o)).toBeUndefined();
});

test.serial("disabling Codex prevents fallback tracking on a previously active turn", async () => {
  await event("UserPromptSubmit");
  process.env.OMCA_DISABLED_HOOKS = "codex";
  await expect(command(o, ["track", JSON.stringify(first)])).rejects.toThrow("No automatic tracking");
  expect(snapshot(o)?.steps).toEqual([]);
});

test.serial("simple tasks and disabled tracking stay quiet, and a failed preview cannot break tracking", async () => {
  expect(await event("PostToolUse", update("a", first.slice(0, 1)))).toEqual({});
  expect(sidebarPath(o)).toBeUndefined();
  process.env.OMCA_DISABLED_HOOKS = "tracking";
  expect(await event("PostToolUse", update("b"))).toEqual({});
  expect(snapshot(o)?.steps).toHaveLength(1);
  process.env.OMCA_DISABLED_HOOKS = "sidebar";
  expect(await event("PostToolUse", update("c"))).toEqual({});
  delete process.env.OMCA_DISABLED_HOOKS;
  expect(sidebarPath(o)).toBeUndefined();
  const base = progressBase(o);
  if (process.platform !== "win32") symlinkSync(o.root, base);
  else mkdirSync(join(base, "Tasks.md"), { recursive: true });
  expect(await event("PostToolUse", update("d", next))).toEqual({});
  expect(existsSync(join(o.root, "Tasks.md"))).toBe(false);
  expect(snapshot(o)?.sidebarRequested).toBeUndefined();
  expect(display()).toContain("1/2");
});
