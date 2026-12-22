import type { On } from "claude-code";
import { type Engine, expect } from "claude-code/testing";
import type { Host } from "../../hooks/host.ts";
import { loadSession, readOptions } from "../../hooks/register.ts";
import { taskTools } from "../../hooks/task-tools.ts";
import { nextActions } from "../../src/core/next-actions.ts";
import { test } from "./kit.ts";
import { type Layout, PLUGIN, POSIX, ROOT, SESSION, WINDOWS, type World, world, write } from "./world.ts";

const MARKER = `${ROOT}/.omca/state/mod/${SESSION}.json`;
const STARTED_MS = Date.UTC(2026, 9, 2, 12, 0, 0);

function engine(on: On, env: Readonly<Record<string, string>> = {}): World {
  const w = world(on, {}, {}, env);
  on("session.start", (_$, e) => ({ cwd: e.cwd }));
  on("turn.start", (_$, e) => ({ turnId: e.turnId }));
  on("session.usage", () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits: [] } }));
  on("command.register", (_$, e) => ({ value: { command: e.name } }));
  on("fs.write", (_$, e) => (write(w, e.path, e.text), { value: undefined }));
  return w;
}

const start = ($: Engine) => $.session.start({ cwd: ROOT, surface: "terminal", isInteractive: true });
const marker = (w: World): unknown => JSON.parse(w.files.get(MARKER)?.text ?? "null");

test("session start writes the marker with its time, the plugin version and the options", async ($, on) => {
  const w = engine(on);
  await start($);
  const manifest = w.reads.find((path) => path.endsWith("/.claude-plugin/plugin.json")) ?? "";
  expect(marker(w)).toEqual({ written_at: STARTED_MS, version: null, options: { showBand: true, enableKeywordTriggers: false, statusLine: true }, task_tools: true, task_list: null, own_task_list: null });
  expect(w.logs.filter((line) => line.startsWith("cannot read"))).toEqual([`cannot read the plugin version: ENOENT: no such file, ${manifest}`]);

  write(w, manifest, '{ "name": "oh-my-claudeagent", "version": "3.0.0" }');
  await w.clock.advance(60_000);
  await $.turn.start({ text: "go", turnId: "t-1" });
  expect(marker(w)).toEqual({
    written_at: STARTED_MS + 60_000,
    version: "3.0.0",
    options: { showBand: true, enableKeywordTriggers: false, statusLine: true },
    task_tools: true,
    task_list: null,
    own_task_list: null,
  });
});

test("a session id that cannot name a file writes no marker and says so", async ($, on) => {
  const w = engine(on);
  w.sessionId = "../escape";
  await start($);

  expect([...w.files.keys()].filter((path) => path.includes("/.omca/state/mod/"))).toEqual([]);
  expect(w.logs).toContain('mod-marker: the session id "../escape" cannot name a file');
});

test("each main-loop turn start rewrites the marker with the turn's time", async ($, on) => {
  const w = engine(on);
  await start($);
  for (const turnId of ["t-1", "t-2"]) {
    await w.clock.advance(1_000);
    await $.turn.start({ text: "go", turnId });
  }
  expect(marker(w)).toMatchObject({ written_at: STARTED_MS + 2_000 });
});

test("a refused move still writes the marker, removes the temp file and logs the refusal", async ($, on) => {
  const w = engine(on);
  w.moveDeny = "EACCES: permission denied";
  await start($);

  expect(marker(w)).toMatchObject({ written_at: STARTED_MS, task_tools: true });
  expect([...w.files.keys()].filter((path) => path.endsWith(".tmp"))).toEqual([]);
  expect(w.logs.some((line) => line.startsWith("cannot move ") && line.endsWith("writing in place: EACCES: permission denied"))).toBe(true);
});

test("a refused move and a refused removal still write the marker and leave the temp file", async ($, on) => {
  const w = engine(on);
  w.moveDeny = "EACCES: permission denied";
  w.removeDeny = "EACCES: permission denied";
  await start($);

  expect(marker(w)).toMatchObject({ written_at: STARTED_MS });
  expect([...w.files.keys()].filter((path) => path.endsWith(".tmp"))).toHaveLength(1);
  expect(w.logs.some((line) => line.startsWith("cannot remove "))).toBe(true);
});

test("a submitted prompt rewrites the marker before the prompt goes on, so the server's prompt hook reads it fresh", async ($, on) => {
  const w = engine(on);
  let seen: unknown;
  on("prompt.submit", (_$, e) => ((seen = marker(w)), { text: e.text }));
  await start($);
  await w.clock.advance(5_000);
  await $.prompt.submit({ text: "go", origin: { kind: "composer" }, wait: false });
  expect(seen).toMatchObject({ written_at: STARTED_MS + 5_000 });
});

test("a subagent's turn start writes no marker", async ($, on) => {
  const w = engine(on);
  await $.turn.start({ text: "go", turnId: "t-1", agentId: "a1" });
  expect(w.files.has(MARKER)).toBe(false);
});

test("the marker carries the plugin option that turns keyword triggers on", { options: { enableKeywordTriggers: true } }, async ($, on) => {
  const w = engine(on);
  await start($);
  expect(marker(w)).toMatchObject({ options: { enableKeywordTriggers: true } });
});

type Git = { stdout: string } | { exitCode: number; stderr: string } | { deny: string };

// The session starts in `layout.root`, and git answers `git` there ahead of `world`'s own answer.
function launched(on: On, layout: Layout, git: Git): { w: World; runs: { argv: string[]; cwd: string | undefined }[]; lists: (string | undefined)[]; writes: string[] } {
  const writes: string[] = [];
  const runs: { argv: string[]; cwd: string | undefined }[] = [];
  const lists: (string | undefined)[] = [];
  on("process.run", (_$, e, next) => {
    if (e.argv.join(" ") !== "git rev-parse --show-toplevel") return next(e);
    runs.push({ argv: [...e.argv], cwd: e.init?.cwd });
    if ("deny" in git) return { deny: git.deny };
    const result = "stdout" in git ? { exitCode: 0, stdout: git.stdout, stderr: "" } : { ...git, stdout: "" };
    return { value: { ...result, isStdoutTruncated: false, isStderrTruncated: false } };
  });
  const w = world(on, {}, {}, {}, layout);
  on("session.start", (_$, e) => ({ cwd: e.cwd }));
  on("turn.start", (_$, e) => ({ turnId: e.turnId }));
  on("session.usage", () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits: [] } }));
  on("command.register", (_$, e) => ({ value: { command: e.name } }));
  on("fs.write", (_$, e) => (write(w, e.path, e.text), { value: undefined }));
  w.onMove = (to) => writes.push(to);
  on("env.set", (_$, e) => (e.name === "CLAUDE_CODE_TASK_LIST_ID" && lists.push(e.value), { value: {} }));
  return { w, runs, lists, writes };
}

const at = (root: string, base: Layout = POSIX): Layout => ({ ...base, root });
const markers = (w: World): string[] => [...w.files.keys()].filter((path) => path.includes("/.omca/state/mod/"));

test("a launch from a subdirectory writes the marker at the repository's top level and names the session's own list", async ($, on) => {
  const { w, runs, lists } = launched(on, at("/work/sub/deeper"), { stdout: "/work\n" });
  await $.session.start({ cwd: "/work/sub/deeper", surface: "terminal", isInteractive: true });
  expect(runs).toEqual([{ argv: ["git", "rev-parse", "--show-toplevel"], cwd: "/work/sub/deeper" }]);
  expect(markers(w)).toEqual([MARKER]);
  expect(lists).toEqual([SESSION]);
});

test("a launch inside a worktree resolves to the worktree's top level", async ($, on) => {
  const top = "/work/.claude/worktrees/wt";
  const { w, lists } = launched(on, at(`${top}/src`), { stdout: `${top}\n` });
  await $.session.start({ cwd: `${top}/src`, surface: "terminal", isInteractive: true });
  expect(markers(w)).toEqual([`${top}/.omca/state/mod/${SESSION}.json`]);
  expect(lists).toEqual([SESSION]);
});

test("outside a repository the session's own root stays the root", async ($, on) => {
  const { w, lists } = launched(on, at("/scratch"), { exitCode: 128, stderr: "fatal: not a git repository (or any of the parent directories): .git" });
  await $.session.start({ cwd: "/scratch", surface: "terminal", isInteractive: true });
  expect(markers(w)).toEqual([`/scratch/.omca/state/mod/${SESSION}.json`]);
  expect(lists).toEqual([SESSION]);
});

test("git that cannot run leaves the session's own root", async ($, on) => {
  const { w } = launched(on, at("/elsewhere"), { deny: "spawn git ENOENT" });
  await $.session.start({ cwd: "/elsewhere", surface: "terminal", isInteractive: true });
  expect(markers(w)).toEqual([`/elsewhere/.omca/state/mod/${SESSION}.json`]);
});

test("git runs once per session root and again after the root moves", async ($, on) => {
  const layout = at("/work/sub");
  const { w, runs } = launched(on, layout, { stdout: "/work\n" });
  await $.session.start({ cwd: layout.root, surface: "terminal", isInteractive: true });
  await w.clock.advance(1_000);
  await $.turn.start({ text: "go", turnId: "t-1" });
  expect(runs.map((run) => run.cwd)).toEqual(["/work/sub"]);
  layout.root = "/work/other";
  await w.clock.advance(1_000);
  await $.turn.start({ text: "go", turnId: "t-2" });
  expect(runs.map((run) => run.cwd)).toEqual(["/work/sub", "/work/other"]);
});

test("on Windows git's forward-slash top level takes the engine's backslashes", async ($, on) => {
  const { w, lists, writes } = launched(on, at("C:\\work\\sub", WINDOWS), { stdout: "C:/work\n" });
  await $.session.start({ cwd: "C:\\work\\sub", surface: "terminal", isInteractive: true });
  expect(markers(w)).toEqual([`C:/work/.omca/state/mod/${SESSION}.json`]);
  const written = writes.filter((path) => /[\\/]\.omca[\\/]state[\\/]mod[\\/]/.test(path)).map((path) => path.slice(path.indexOf("C:")));
  const spelled = `C:\\work/.omca/state/mod/${SESSION}.json`;
  // A Windows host writes every separator of a drive path as a backslash, so only a POSIX host shows the mod's own spelling.
  expect([[spelled], [spelled.replaceAll("/", "\\")]]).toContainEqual(written);
  expect(lists).toEqual([SESSION]);
});

const LIST_ID = SESSION;
const TOOLS_ON = ["CLAUDE_CODE_ENABLE_TODO_TOOLS", "1"];
const LIST_NAMED = ["CLAUDE_CODE_TASK_LIST_ID", LIST_ID];
const OWNED = ["OMCA_TASK_LIST_OWNER", `${SESSION}:${LIST_ID}`];

// `mock.env` answers reads from the variables it was given, so a set is fed back here as the client's
// would be. The read hook goes first, ahead of the one `world` registers, to see the set value.
function recording(on: On, env: Readonly<Record<string, string>> = {}): { w: World; sets: unknown[] } {
  const sets: unknown[] = [];
  const written = new Map<string, string>();
  for (const name of ["CLAUDE_CODE_TASK_LIST_ID", "OMCA_TASK_LIST_OWNER"]) {
    on("env.get", { name }, (_$, e, next) => {
      const value = written.get(e.name);
      return value === undefined ? next(e) : { value };
    });
  }
  const w = engine(on, env);
  on("env.set", (_$, e) => {
    sets.push([e.name, e.value]);
    if (e.value !== undefined) written.set(e.name, e.value);
    if (e.name === "CLAUDE_CODE_ENABLE_TODO_TOOLS") w.tools = ["Bash", "TaskCreate", "TaskUpdate"];
    return { value: {} };
  });
  return { w, sets };
}

test("session start turns the task tools on where nothing set the variable, and the marker reports them", async ($, on) => {
  const { w, sets } = recording(on);
  w.tools = ["Bash"];
  await start($);
  expect(sets).toEqual([TOOLS_ON, LIST_NAMED, OWNED]);
  expect(marker(w)).toMatchObject({ task_tools: true });
});

test("a value someone set stays, and the marker reports the tools off", async ($, on) => {
  const { w, sets } = recording(on, { CLAUDE_CODE_ENABLE_TODO_TOOLS: "0" });
  w.tools = ["Bash"];
  await start($);
  expect(sets).toEqual([LIST_NAMED, OWNED]);
  expect(marker(w)).toMatchObject({ task_tools: false });
});

test("session start names the session's own task list where nothing named one, and the marker reports it as its own", async ($, on) => {
  const { w, sets } = recording(on);
  await start($);
  expect(sets).toEqual([TOOLS_ON, LIST_NAMED, OWNED]);
  expect(marker(w)).toMatchObject({ task_list: LIST_ID, own_task_list: LIST_ID });
});

test("a task list id someone set stays, and the marker records no own list", async ($, on) => {
  const { w, sets } = recording(on, { CLAUDE_CODE_TASK_LIST_ID: "the-org-list" });
  await start($);
  expect(sets).toEqual([TOOLS_ON]);
  expect(marker(w)).toMatchObject({ task_list: "the-org-list", own_task_list: null });
});

test("a list someone set over one the mod named stays, since the owner variable names another list", async ($, on) => {
  const { w, sets } = recording(on, { CLAUDE_CODE_TASK_LIST_ID: "the-org-list", OMCA_TASK_LIST_OWNER: "parent:parent" });
  await start($);
  expect(sets).toEqual([TOOLS_ON]);
  expect(marker(w)).toMatchObject({ task_list: "the-org-list", own_task_list: null });
});

test("on a list someone set, the marker keeps the own list an earlier marker recorded", async ($, on) => {
  const { w } = recording(on, { CLAUDE_CODE_TASK_LIST_ID: "the-org-list" });
  write(w, MARKER, JSON.stringify({ written_at: 1, task_list: LIST_ID, own_task_list: LIST_ID }));
  await start($);
  expect(marker(w)).toMatchObject({ task_list: "the-org-list", own_task_list: LIST_ID });
});

test("a list the mod named for the session that started this process is not inherited: a child session names its own", async ($, on) => {
  const { w, sets } = recording(on, { CLAUDE_CODE_TASK_LIST_ID: "parent", OMCA_TASK_LIST_OWNER: "parent:parent" });
  await start($);
  expect(sets).toEqual([TOOLS_ON, LIST_NAMED, OWNED]);
  expect(marker(w)).toMatchObject({ task_list: LIST_ID, own_task_list: LIST_ID });
});

test("a reload that finds the list the mod named for this session keeps it", async ($, on) => {
  const { w, sets } = recording(on, { CLAUDE_CODE_ENABLE_TODO_TOOLS: "1", CLAUDE_CODE_TASK_LIST_ID: LIST_ID, OMCA_TASK_LIST_OWNER: `${SESSION}:${LIST_ID}` });
  await start($);
  expect(sets).toEqual([]);
  expect(marker(w)).toMatchObject({ task_list: LIST_ID, own_task_list: LIST_ID });
});

test("an empty task list id counts as unset", async ($, on) => {
  const { w, sets } = recording(on, { CLAUDE_CODE_TASK_LIST_ID: "" });
  await start($);
  expect(sets).toContainEqual(LIST_NAMED);
  expect(marker(w)).toMatchObject({ task_list: LIST_ID });
});

test("a resumed session goes back to the own list its marker recorded", async ($, on) => {
  const { w, sets } = recording(on);
  write(w, MARKER, JSON.stringify({ written_at: 1, task_list: "the-org-list", own_task_list: "the-earlier-list" }));
  await start($);
  expect(sets).toEqual([TOOLS_ON, ["CLAUDE_CODE_TASK_LIST_ID", "the-earlier-list"], ["OMCA_TASK_LIST_OWNER", `${SESSION}:the-earlier-list`]]);
  expect(marker(w)).toMatchObject({ task_list: "the-earlier-list", own_task_list: "the-earlier-list" });
});

test("a resumed session that only ever used a list someone set goes back to that list", async ($, on) => {
  const { w, sets } = recording(on);
  write(w, MARKER, JSON.stringify({ written_at: 1, task_list: "the-org-list", own_task_list: null }));
  await start($);
  expect(sets).toContainEqual(["CLAUDE_CODE_TASK_LIST_ID", "the-org-list"]);
  expect(marker(w)).toMatchObject({ task_list: "the-org-list" });
});

test("a resumed session whose marker an older OMCA wrote starts on its own list, since that list was the whole checkout's", async ($, on) => {
  const { w, sets } = recording(on);
  write(w, MARKER, JSON.stringify({ written_at: 1, task_list: "omca-work-0123abcd" }));
  await start($);
  expect(sets).toEqual([TOOLS_ON, LIST_NAMED, OWNED]);
  expect(marker(w)).toMatchObject({ task_list: LIST_ID, own_task_list: LIST_ID });
});

test("a resumed session that used the old checkout-wide list takes its own, since every session shared that one", async ($, on) => {
  const { w, sets } = recording(on);
  write(w, MARKER, JSON.stringify({ written_at: 1, task_list: "omca-work-0123abcd", own_task_list: null }));
  await start($);
  expect(sets).toEqual([TOOLS_ON, LIST_NAMED, OWNED]);
});

test("a resumed session whose marker sits under another worktree of the repository takes the list recorded there", async ($, on) => {
  const worktree = `${ROOT}/.claude/worktrees/wt`;
  const listed = `worktree ${ROOT}\nHEAD 0\nbranch refs/heads/main\n\nworktree ${worktree}\nHEAD 0\nbranch refs/heads/wt\n`;
  on("process.run", { argv: ["git", "-C", ROOT, "worktree", "list", "--porcelain"] }, () => ({
    value: { exitCode: 0, stdout: listed, stderr: "", isStdoutTruncated: false, isStderrTruncated: false },
  }));
  const { w, sets } = recording(on);
  write(w, `${worktree}/.omca/state/mod/${SESSION}.json`, JSON.stringify({ written_at: 1, task_list: "the-worktree-list", own_task_list: "the-worktree-list" }));
  await start($);
  expect(sets).toContainEqual(["CLAUDE_CODE_TASK_LIST_ID", "the-worktree-list"]);
});

test("a marker that does not parse is logged and the session takes its own list", async ($, on) => {
  const { w, sets } = recording(on);
  write(w, MARKER, "{torn");
  await start($);
  expect(sets).toContainEqual(LIST_NAMED);
  expect(w.logs.some((line) => line.startsWith(`omca could not read the marker of session ${SESSION}: `))).toBe(true);
});

// The test kit cannot answer `session.load`, whose `{ id }` is core's alone, so the swap runs on a stand-in host.
function standIn(files: Readonly<Record<string, string>>, env: { list?: string; owner?: string } = {}): { host: Host; sets: string[]; owners: string[] } {
  const sets: string[] = [];
  const owners: string[] = [];
  let { list, owner } = env;
  const host = {
    log: () => {},
    session: { root: async () => ROOT, id: async () => SESSION },
    env: { CLAUDE_CODE_ENABLE_TODO_TOOLS: async () => "1", CLAUDE_CODE_TASK_LIST_ID: async () => list, OMCA_TASK_LIST_OWNER: async () => owner },
    fs: { exists: async (path: string) => path in files, read: async (path: string) => files[path] ?? "" },
    nameTaskList: async (id: string) => {
      sets.push(id);
      list = id;
      return {};
    },
    ownTaskList: async (value: string) => {
      owners.push(value);
      owner = value;
      return {};
    },
  } as unknown as Host;
  return { host, sets, owners };
}

const OTHER = "s2";
const OTHER_MARKER = `${ROOT}/.omca/state/mod/${OTHER}.json`;
const started = (host: Host) => taskTools["session.start"]?.post?.(host, { cwd: ROOT } as never, { cwd: ROOT } as never);
const swapped = (host: Host, e: { id?: string; messages?: readonly never[] }, id: string) => taskTools["session.load"]?.post?.(host, e as never, { id } as never);

test("/resume of a saved session moves to the own list its marker recorded, and the owner variable follows", async () => {
  const { host, sets, owners } = standIn({ [OTHER_MARKER]: JSON.stringify({ written_at: 1, task_list: "the-resumed-list", own_task_list: "the-resumed-list" }) });
  await started(host);
  await swapped(host, { id: OTHER }, OTHER);
  expect(sets).toEqual([SESSION, "the-resumed-list"]);
  expect(owners).toEqual([`${SESSION}:${SESSION}`, `${OTHER}:the-resumed-list`]);
});

test("/resume of a session with no marker moves to that session's own list", async () => {
  const { host, sets } = standIn({});
  await started(host);
  await swapped(host, { id: OTHER }, OTHER);
  expect(sets).toEqual([SESSION, OTHER]);
});

test("/resume of a session an older OMCA marked moves to that session's own list", async () => {
  const { host, sets } = standIn({ [OTHER_MARKER]: JSON.stringify({ written_at: 1, task_list: "omca-work-0123abcd" }) });
  await started(host);
  await swapped(host, { id: OTHER }, OTHER);
  expect(sets).toEqual([SESSION, OTHER]);
});

test("/clear, a branch and a rewind keep the list, and the owner variable names the session now in front", async () => {
  const { host, sets, owners } = standIn({});
  await started(host);
  await swapped(host, { messages: [] }, "s3");
  await swapped(host, { messages: [{ role: "user", handle: "h1" }] as never }, "s4");
  await swapped(host, { id: "s4", messages: [] }, "s4");
  expect(sets).toEqual([SESSION]);
  expect(owners).toEqual([`${SESSION}:${SESSION}`, `s3:${SESSION}`, `s4:${SESSION}`, `s4:${SESSION}`]);
});

test("a task list id someone set stays through /resume", async () => {
  const { host, sets, owners } = standIn({}, { list: "the-org-list" });
  await started(host);
  await swapped(host, { id: OTHER }, OTHER);
  expect([sets, owners]).toEqual([[], []]);
});

test("a list someone set after the mod named one stays through /resume", async () => {
  const { host, sets } = standIn({}, { list: "the-org-list", owner: `${SESSION}:${SESSION}` });
  await started(host);
  await swapped(host, { id: OTHER }, OTHER);
  expect(sets).toEqual([]);
});

test("a reload keeps the list the mod named, and /resume still moves it", async () => {
  const { host, sets } = standIn({}, { list: SESSION, owner: `${SESSION}:${SESSION}` });
  await started(host);
  await swapped(host, { id: OTHER }, OTHER);
  expect(sets).toEqual([OTHER]);
});

test("a refused existence check is logged and the session takes its own list", async () => {
  const { host, sets } = standIn({});
  const logs: string[] = [];
  const refusing = { ...host, log: (text: string) => logs.push(text), fs: { ...host.fs, exists: async () => Promise.reject(new Error("refused")) } } as Host;
  await started(refusing);
  expect(sets).toEqual([SESSION]);
  expect(logs).toContain(`omca could not read the marker of session ${SESSION}: refused`);
});

// Every host call `session.load`'s features make, answered from memory, with each atom a value and a version.
function swapHost(files: Map<string, string>, vars: Map<string, string>, id: () => string): { host: Host; atoms: Map<string, unknown> } {
  const atoms = new Map<string, unknown>();
  const versions = new Map<string, number>();
  const atom = (key: string) => ({
    get: async () => ({ value: atoms.get(key), version: versions.get(key) ?? 0 }),
    set: async (value: unknown) => (atoms.set(key, value), versions.set(key, (versions.get(key) ?? 0) + 1), { isSet: true }),
  });
  const under = (dir: string) => [...files.keys()].filter((path) => path.startsWith(`${dir}/`));
  const host = {
    options: readOptions({}),
    plugin: { name: PLUGIN, root: "/plugin" },
    log: () => {},
    session: { root: async () => ROOT, id: async () => id() },
    clock: { now: async () => STARTED_MS },
    tool: { list: async () => [{ name: "TaskCreate" }, { name: "TaskUpdate" }] },
    env: new Proxy({}, { get: (_target, name: string) => async () => vars.get(name) }),
    fs: {
      exists: async (path: string) => files.has(path) || under(path).length > 0,
      read: async (path: string) => files.get(path) ?? Promise.reject(new Error(`ENOENT: ${path}`)),
      write: async (path: string, text: string) => void files.set(path, text),
      rename: async (from: string, to: string) => void (files.set(to, files.get(from) ?? ""), files.delete(from)),
      remove: async (path: string) => void files.delete(path),
      list: async (dir: string) => under(dir).map((path) => ({ name: path.slice(dir.length + 1), kind: "file" })),
    },
    state: new Proxy({}, { get: (_target, key: string) => atom(key) }),
    process: { run: async () => ({ exitCode: 128, stdout: "", stderr: "not a git repository" }) },
    nameTaskList: async (list: string) => (vars.set("CLAUDE_CODE_TASK_LIST_ID", list), {}),
    ownTaskList: async (owner: string) => (vars.set("OMCA_TASK_LIST_OWNER", owner), {}),
  } as unknown as Host;
  return { host, atoms };
}

test("a swap moves the list before the marker records it, and reads the tasks before the band offers them", async () => {
  const task = { id: "1", subject: "a", description: "", activeForm: "", status: "pending", blocks: [], blockedBy: [], metadata: { run: "widget" } };
  const files = new Map([
    [OTHER_MARKER, JSON.stringify({ written_at: 1, task_list: "the-resumed-list", own_task_list: "the-resumed-list" })],
    ["/home/u/.claude/tasks/the-resumed-list/1.json", JSON.stringify(task)],
  ]);
  const vars = new Map([["HOME", "/home/u"], ["CLAUDE_CODE_TASK_LIST_ID", SESSION], ["OMCA_TASK_LIST_OWNER", `${SESSION}:${SESSION}`]]);
  const { host, atoms } = swapHost(files, vars, () => OTHER);
  atoms.set("runs", ["widget"]);
  await loadSession(host, { id: OTHER }, async () => ({ id: OTHER }));
  expect(JSON.parse(files.get(OTHER_MARKER) ?? "null")).toMatchObject({ written_at: STARTED_MS, task_list: "the-resumed-list", own_task_list: "the-resumed-list" });
  expect(atoms.get("nextActions")).toEqual(nextActions({ isRunOpen: true }));
});

test("a refused set is logged and costs the session nothing else", async ($, on) => {
  const w = engine(on);
  on("env.set", () => ({ value: { deny: "managed settings hold another value" } }));
  await start($);
  expect(w.logs).toContain("omca could not set up the task list: managed settings hold another value");
  expect(w.files.has(MARKER)).toBe(true);
});

test("the marker follows the tools at each main turn, as they catch up after session start under claude -p", async ($, on) => {
  const w = engine(on);
  w.tools = ["Bash"];
  on("env.set", () => ({ value: {} }));
  await start($);
  expect(marker(w)).toMatchObject({ task_tools: false });
  w.tools = ["Bash", "TaskCreate", "TaskUpdate"];
  await w.clock.advance(1_000);
  await $.turn.start({ text: "go", turnId: "t-1" });
  expect(marker(w)).toMatchObject({ task_tools: true });
});

test("one task tool without the other counts as off", async ($, on) => {
  const w = engine(on);
  w.tools = ["Bash", "TaskCreate"];
  on("env.set", () => ({ value: {} }));
  await start($);
  expect(marker(w)).toMatchObject({ task_tools: false });
});
