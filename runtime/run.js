// @bun
// servers/codex/activity.ts
import { mkdirSync as mkdirSync2 } from "fs";

// src/core/tool-input.ts
var isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

// servers/io.ts
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from "fs";
import { hostname } from "os";
import { dirname, join, resolve } from "path";
var LOCK_STALE_MS = 30000;
var limits = { lockMs: 1e4, gitMs: 5000 };
var BUSY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
var BUSY_TRIES = 10;
var BUSY_BACKOFF_MIN_MS = 5;
var BUSY_BACKOFF_MAX_MS = 50;
var LINK_UNSUPPORTED_CODES = new Set(["EPERM", "ENOSYS", "EOPNOTSUPP", "EINVAL"]);
var LOCK_HOST = hostname().replace(/\s+/g, "_") || "unknown";
var LOCK_FORMAT = /^([1-9]\d*) (\d+) \S+(?: (\S+))?$/;
var errorCode = (error) => error instanceof Error && ("code" in error) && typeof error.code === "string" ? error.code : undefined;
var hasCode = (error, code) => errorCode(error) === code;
var isIn = (codes, error) => {
  const code = errorCode(error);
  return code !== undefined && codes.has(code);
};
var refusedCreates = new WeakSet;
function create(make) {
  try {
    make();
  } catch (error) {
    if (error instanceof Error)
      refusedCreates.add(error);
    throw error;
  }
}
var tempPath = (path) => `${path}.${crypto.randomUUID()}.tmp`;
function retryBusy(operation) {
  for (let attempt = 1;; attempt++) {
    try {
      return operation();
    } catch (error) {
      if (attempt === BUSY_TRIES || !isIn(BUSY_CODES, error))
        throw error;
      Bun.sleepSync(Math.min(BUSY_BACKOFF_MAX_MS, BUSY_BACKOFF_MIN_MS * 2 ** (attempt - 1)));
    }
  }
}
function bestEffort(what, cleanup) {
  try {
    cleanup();
  } catch (error) {
    console.error(`omca: ${what} failed:`, error);
  }
}
var removeFile = (path) => retryBusy(() => rmSync(path, { force: true }));
var NOT_A_REPOSITORY = /not a git repository/i;
var roots = new Map;
function projectRoot(dir) {
  let root = roots.get(dir);
  if (root === undefined) {
    root = findRoot(dir);
    roots.set(dir, root);
  }
  return root;
}
function findRoot(dir) {
  try {
    const git = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"], {
      cwd: dir,
      env: process.env,
      stderr: "pipe",
      timeout: limits.gitMs,
      windowsHide: true
    });
    const top = git.stdout.toString().trim();
    if (git.exitCode === 0 && top !== "")
      return resolve(top);
    const detail = git.stderr.toString().trim();
    if (detail !== "" && !NOT_A_REPOSITORY.test(detail))
      console.error(`omca: git rev-parse --show-toplevel failed in ${dir}; using it as the project root: ${detail}`);
    return dir;
  } catch (error) {
    if (!hasCode(error, "ENOENT"))
      throw error;
    console.error(`omca: could not run git in ${dir}; using it as the project root:`, error);
    return dir;
  }
}
function writeFileAtomic(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = tempPath(path);
  try {
    const fd = openSync(temp, "wx");
    try {
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    retryBusy(() => renameSync(temp, path));
  } catch (error) {
    bestEffort(`removing ${temp}`, () => removeFile(temp));
    throw error;
  }
}
function readOrNull(path) {
  try {
    return retryBusy(() => readFileSync(path, "utf8"));
  } catch (error) {
    if (hasCode(error, "ENOENT"))
      return null;
    throw error;
  }
}
function unlinkOrGone(path) {
  try {
    retryBusy(() => unlinkSync(path));
    return true;
  } catch (error) {
    if (hasCode(error, "ENOENT"))
      return false;
    throw error;
  }
}
var directoryOf = (lockPath) => `${lockPath}.d`;
var ownerOf = (lockPath) => join(directoryOf(lockPath), "owner");
function takeDirectory(temp, lockPath) {
  const directory = directoryOf(lockPath);
  try {
    create(() => mkdirSync(directory));
  } catch (error) {
    if (hasCode(error, "EEXIST"))
      return false;
    throw error;
  }
  try {
    retryBusy(() => renameSync(temp, ownerOf(lockPath)));
  } catch (error) {
    bestEffort(`removing ${directory}`, () => retryBusy(() => rmSync(directory, { recursive: true, force: true })));
    throw error;
  }
  return true;
}
function tryTake(lockPath, content) {
  const temp = tempPath(lockPath);
  create(() => writeFileSync(temp, content, { flag: "wx" }));
  try {
    linkSync(temp, lockPath);
    return true;
  } catch (error) {
    if (hasCode(error, "EEXIST"))
      return statSync(temp).nlink === 2;
    if (isIn(LINK_UNSUPPORTED_CODES, error))
      return takeDirectory(temp, lockPath);
    throw error;
  } finally {
    bestEffort(`removing ${temp}`, () => removeFile(temp));
  }
}
function drop(lockPath) {
  if (!unlinkOrGone(lockPath))
    retryBusy(() => rmSync(directoryOf(lockPath), { recursive: true, force: true }));
}
function holderOf(lockPath) {
  return readOrNull(lockPath) ?? readOrNull(ownerOf(lockPath));
}
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !hasCode(error, "ESRCH");
  }
}
function isStale(content) {
  const match = LOCK_FORMAT.exec(content);
  if (!match)
    return true;
  const [, pid = "", at = "", host] = match;
  return Date.now() - Number(at) > LOCK_STALE_MS || host === LOCK_HOST && !pidAlive(Number(pid));
}
function inspect(lockPath) {
  const file = readOrNull(lockPath);
  if (file !== null)
    return isStale(file) ? "stale" : "held";
  const owner = readOrNull(ownerOf(lockPath));
  if (owner !== null && LOCK_FORMAT.test(owner))
    return isStale(owner) ? "stale" : "held";
  const directory = statSync(directoryOf(lockPath), { throwIfNoEntry: false });
  if (directory === undefined)
    return "free";
  return Date.now() - directory.mtimeMs > LOCK_STALE_MS ? "stale" : "held";
}
function breakStale(lockPath) {
  const breakPath = `${lockPath}.break`;
  const token = `${process.pid} ${Date.now()} ${crypto.randomUUID()} ${LOCK_HOST}`;
  if (!tryTake(breakPath, token)) {
    if (inspect(breakPath) === "stale")
      drop(breakPath);
    return false;
  }
  try {
    if (inspect(lockPath) === "stale")
      drop(lockPath);
  } finally {
    bestEffort(`releasing ${breakPath}`, () => drop(breakPath));
  }
  return true;
}
function tryAcquire(lockPath, nonce) {
  try {
    for (;; ) {
      const held = `${process.pid} ${Date.now()} ${nonce} ${LOCK_HOST}`;
      if (tryTake(lockPath, held))
        return held;
      if (inspect(lockPath) !== "stale" || !breakStale(lockPath))
        return;
    }
  } catch (error) {
    if (isIn(BUSY_CODES, error) && !(error instanceof Error && refusedCreates.has(error)))
      return;
    throw error;
  }
}
function release(lockPath, held) {
  bestEffort(`releasing ${lockPath}`, () => {
    if (holderOf(lockPath) === held)
      drop(lockPath);
    else
      console.error(`omca: ${lockPath} no longer holds this holder's token; left in place`);
  });
}
async function withLock(lockPath, fn, timeoutMs = limits.lockMs) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const nonce = crypto.randomUUID();
  const deadline = Date.now() + timeoutMs;
  let held;
  while ((held = tryAcquire(lockPath, nonce)) === undefined) {
    if (Date.now() >= deadline)
      throw new Error(`timed out after ${timeoutMs} ms waiting for ${lockPath}`);
    await Bun.sleep(1 + Math.random() * 4);
  }
  try {
    return await fn();
  } finally {
    release(lockPath, held);
  }
}

// servers/local-state.ts
import { closeSync as closeSync2, constants, fstatSync, lstatSync, openSync as openSync2, readSync, realpathSync as realpathSync2 } from "fs";
import { basename, dirname as dirname2, isAbsolute, join as join2, relative, resolve as resolve2 } from "path";
var STATE_FILE_BYTE_LIMIT = 4 * 1024 * 1024;
function canonical(path) {
  try {
    return realpathSync2.native(path);
  } catch (error) {
    if (!hasCode(error, "ENOENT"))
      throw error;
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new Error("Dangling symlinks are not allowed");
    const parent = dirname2(path);
    if (parent === path)
      throw error;
    return join2(canonical(parent), basename(path));
  }
}
function inside(root, path) {
  const rel = relative(root, path);
  return rel === "" || !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`);
}
var rootOf = (directory) => realpathSync2.native(projectRoot(resolve2(directory)));
function contained(path, root) {
  if (!inside(root, path))
    throw new Error("Path is outside the allowed checkout");
  const actual = canonical(path);
  if (!inside(root, actual))
    throw new Error("Path escapes its allowed directory through a symlink");
  return actual;
}
function readBoundedFile(path, limit) {
  const fd = openSync2(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile())
      throw new Error("Expected a regular file");
    if (stat.size > limit)
      throw new Error(`File exceeds the ${limit}-byte native read limit`);
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (count === 0)
        break;
      length += count;
    }
    if (length > stat.size)
      throw new Error("File grew during inspection; refresh before reading it");
    return bytes.subarray(0, length);
  } finally {
    closeSync2(fd);
  }
}
function readLocal(root, path, limit = STATE_FILE_BYTE_LIMIT) {
  const actual = contained(path, root);
  if (actual !== resolve2(path))
    throw new Error("OMCA state paths must not contain symlinks");
  try {
    return readBoundedFile(actual, limit);
  } catch (error) {
    if (hasCode(error, "ENOENT"))
      return null;
    throw error;
  }
}

// servers/codex/progress.ts
import { createHash } from "crypto";
import { realpathSync as realpathSync3 } from "fs";
import { homedir } from "os";
import { basename as basename2, dirname as dirname3, join as join3, resolve as resolve3 } from "path";
var key = (s) => createHash("sha256").update(s).digest("hex");
var safe = (s) => typeof s === "string" && /^[\w.:-]{1,128}$/.test(s) ? s : "";
function dir() {
  const cache = resolve3(import.meta.dir, "../../../..");
  const installed = basename2(cache) === "cache" && basename2(dirname3(cache)) === "plugins";
  const home = installed ? dirname3(dirname3(cache)) : process.env.CODEX_HOME || join3(homedir(), ".codex");
  return join3(realpathSync3.native(home), "omca", "progress");
}
function progressBase(o) {
  return join3(dir(), key(JSON.stringify([o.root, o.session, o.thread])));
}
var file = (o) => progressBase(o) + ".json";
function save(o, s) {
  const json = JSON.stringify(s);
  if (Buffer.byteLength(json) > 256 * 1024)
    throw new Error("Oversized progress snapshot");
  writeFileAtomic(file(o), json);
}
function snapshot(o) {
  try {
    const bytes = readLocal(dir(), file(o), 256 * 1024);
    if (!bytes)
      return;
    const s = JSON.parse(bytes.toString());
    if (s.version !== 1 || !Number.isSafeInteger(s.revision) || !safe(s.turn) || !Number.isSafeInteger(s.updated) || typeof s.active !== "boolean" || s.sidebarRequested !== undefined && typeof s.sidebarRequested !== "boolean" || s.managedId !== undefined && !safe(s.managedId) || !Array.isArray(s.steps) || s.steps.length > 100 || !s.steps.every((t) => typeof t.title === "string" && Number.isSafeInteger(t.id) && Array.isArray(t.needs) && t.needs.every(Number.isSafeInteger) && ["pending", "active", "done", "blocked"].includes(t.state)) || !Array.isArray(s.agents) || !s.agents.every((a) => safe(a.id) && safe(a.role) && typeof a.active === "boolean") || !Array.isArray(s.seen) || !s.seen.every((id) => typeof id === "string"))
      return;
    return s;
  } catch {
    return;
  }
}
function taskView(run, saved) {
  const live = saved?.active && Date.now() - saved.updated < 3600000 ? saved : undefined;
  const managed = run && (run.phase === "running" || saved?.managedId === run.id) ? run : undefined;
  const current = managed ? managed.phase === "running" : !!live?.seen.some((id) => !id.startsWith("stop:"));
  const tasks = managed ? managed.tasks.map((t, i) => ({ ...t, id: i + 1 })) : saved?.steps ?? [];
  const active = tasks.find((t) => t.state === "active");
  const blocked = tasks.filter((t) => t.state === "blocked").length;
  const done = tasks.filter((t) => t.state === "done").length;
  const agents = live?.agents.filter((a) => a.active) ?? [];
  return { managed, live, current, tasks, active, blocked, done, agents };
}

// servers/codex/sidebar.ts
import { join as join4 } from "path";

// src/core/kill-switch.ts
function isHookDisabled(list, name) {
  const entries = (list ?? "").split(/[\s,]+/);
  return entries.includes(name) || entries.includes("all") || entries.includes("*");
}

// servers/codex/sidebar.ts
var limit = 256 * 1024;
var pathFor = (o) => join4(progressBase(o), "Tasks.md");
var disabled = () => ["codex", "tracking", "sidebar"].some((key) => isHookDisabled(process.env.OMCA_DISABLED_HOOKS, key));
function sidebarPath(o) {
  try {
    const path = pathFor(o);
    if (!disabled() && readLocal(dir(), path, limit))
      return path;
  } catch {}
  return;
}
function literal(title) {
  const clean = Array.from(title.replace(/\s|\p{C}/gu, " ")).slice(0, 240).join("").trim();
  const fence = "`".repeat(1 + Math.max(0, ...Array.from(clean.matchAll(/`+/g), (m) => m[0].length)));
  return fence + " " + clean + " " + fence;
}
function render(view) {
  const { tasks, done, blocked, managed, current, agents, live } = view;
  const filled = Math.round(done * 10 / tasks.length);
  const phase = managed?.phase ?? (done === tasks.length ? "complete" : current ? "in progress" : "saved");
  const lines = ["# OMCA \xB7 Tasks", "", "**" + done + "/" + tasks.length + " done** \xB7 " + phase + (blocked ? " \xB7 " + blocked + " blocked" : ""), "", "\u25B0".repeat(filled) + "\u25B1".repeat(10 - filled), ""];
  for (const t of tasks) {
    const state = t.state === "active" ? current ? "**Now** " : "Last active " : t.state === "blocked" ? "**Blocked** " : "";
    const after = t.needs.length ? " \xB7 after " + t.needs.map((id) => "#" + id).join(", ") : "";
    lines.push("- [" + (t.state === "done" ? "x" : " ") + "] #" + t.id + " " + state + literal(t.title) + after);
  }
  const check = managed?.checks.at(-1);
  if (check)
    lines.push("", "Last check \xB7 " + (check.code === null ? "unresolved" : check.code === "unavailable" ? "unavailable" : "exit " + check.code));
  if (current && live?.failure !== undefined)
    lines.push("", "Shell exit " + live.failure);
  if (agents.length)
    lines.push("", "Active agents \xB7 " + agents.slice(0, 8).map((a) => literal(a.role)).join(", ") + (agents.length > 8 ? " +" + (agents.length - 8) : ""));
  lines.push("", "If you see **Snapshot**, focus the pane and press **Enter** for live updates.");
  return lines.join(`
`) + `
`;
}
function publish(o, saved, run, accepted) {
  if (disabled())
    return;
  const view = taskView(run, saved);
  if (!view.tasks.length || !saved.sidebarRequested && view.tasks.length < 2)
    return;
  const path = pathFor(o);
  const before = readLocal(dir(), path, limit);
  const markdown = render(view);
  if (Buffer.byteLength(markdown) > limit)
    return;
  if (before?.toString() !== markdown)
    writeFileAtomic(path, markdown);
  if (!accepted || saved.sidebarRequested || !view.current || view.done === view.tasks.length || isHookDisabled(process.env.OMCA_DISABLED_HOOKS, "chat"))
    return;
  saved.sidebarRequested = true;
  save(o, saved);
  return "Unless the user declined the sidebar, use codex_tui.open_in_codex once if available with " + JSON.stringify({ target: { type: "file", path } }) + ". Never reopen it unless asked. If unavailable, continue silently.";
}
async function refreshManaged(o, run) {
  if (disabled() || !snapshot(o))
    return;
  const path = file(o);
  if (contained(path + ".lock", dir()) !== path + ".lock")
    return;
  await withLock(path + ".lock", () => {
    const saved = snapshot(o);
    if (!saved)
      return;
    if (saved.managedId !== run.id) {
      saved.managedId = run.id;
      save(o, saved);
    }
    publish(o, saved, run, false);
  }, 400);
}

// servers/codex/state.ts
import { join as join5, isAbsolute as isAbsolute2 } from "path";
function identity(value) {
  if (typeof value !== "string" || !/^[\w-]{1,128}$/.test(value))
    throw new Error("Native Codex identity required");
  return value;
}
function owner(cwd, session, thread) {
  if (typeof cwd !== "string" || !isAbsolute2(cwd))
    throw new Error("Absolute workspace path required");
  return { root: rootOf(cwd), session: identity(session), thread: identity(thread) };
}
function file2(o) {
  return join5(o.root, ".omca/state/codex", identity(o.session) + ".json");
}
function validRun(r) {
  return isRecord(r) && typeof r.id === "string" && typeof r.title === "string" && typeof r.review === "string" && ["running", "paused", "partial", "complete"].includes(String(r.phase)) && [r.revision, r.rounds, r.stalls, r.seen].every(Number.isSafeInteger) && Array.isArray(r.tasks) && r.tasks.length > 0 && r.tasks.length <= 100 && r.tasks.every((t, i) => isRecord(t) && typeof t.title === "string" && typeof t.note === "string" && ["pending", "active", "done", "blocked"].includes(String(t.state)) && Array.isArray(t.needs) && t.needs.every((n) => Number.isInteger(n) && n > 0 && n <= i)) && Array.isArray(r.checks) && r.checks.every((c) => isRecord(c) && typeof c.command === "string" && typeof c.tree === "string" && typeof c.at === "string" && (c.treeUnfinished === undefined || typeof c.treeUnfinished === "boolean") && (c.final === undefined || typeof c.final === "boolean") && (c.elapsedMs === undefined || typeof c.elapsedMs === "number" && Number.isSafeInteger(c.elapsedMs) && c.elapsedMs >= 0) && (c.code === null || c.code === "unavailable" || Number.isInteger(c.code)));
}
function read(o) {
  const bytes = readLocal(o.root, file2(o));
  if (!bytes)
    return { ...o, version: 1, runs: [] };
  const data = JSON.parse(bytes.toString());
  if (!isRecord(data) || data.version !== 1 || data.session !== o.session || data.thread !== o.thread || data.root !== o.root || !Array.isArray(data.runs) || !data.runs.every(validRun)) {
    throw new Error("Invalid or foreign Codex run state");
  }
  return data;
}
async function mutate(o, change) {
  const path = file2(o);
  if (contained(path, o.root) !== path || contained(path + ".lock", o.root) !== path + ".lock")
    throw new Error("Symlinked state");
  await withLock(path + ".lock", async () => {
    const store = read(o);
    change(store.runs);
    const text = JSON.stringify(store) + `
`;
    if (!store.runs.every(validRun) || Buffer.byteLength(text) > 4 * 1024 * 1024)
      throw new Error("Invalid or oversized state");
    writeFileAtomic(path, text);
    const run = store.runs.at(-1);
    if (run)
      await refreshManaged(o, run).catch(() => {});
  });
}
function summary(run) {
  if (!run)
    return "OMCA idle";
  const done = run.tasks.filter((t) => t.state === "done").length;
  const blocked = run.tasks.filter((t) => t.state === "blocked").length;
  const last = run.checks.at(-1);
  return `OMCA ${run.phase} \xB7 ${done}/${run.tasks.length} done \xB7 ${blocked} blocked \xB7 ${last ? last.code === null ? "check unresolved" : last.code === "unavailable" ? "check unavailable" : "last exit " + last.code : "unchecked"}`;
}

// servers/codex/activity.ts
function checklist(plan, previous = []) {
  if (!Array.isArray(plan) || !plan.length || plan.length > 100)
    throw new Error("Expected 1 to 100 steps");
  const ids = new Map;
  let next = Math.max(0, ...previous.map((t) => t.id));
  for (const item of plan) {
    if (!isRecord(item) || typeof item.step !== "string" || !["pending", "in_progress", "completed"].includes(String(item.status)))
      throw new Error("Invalid step");
    const raw = item.step.replace(/\p{C}/gu, " ").trim();
    const match = raw.match(/^(?:#(\d+)\s+)?(\[blocked\]\s+)?(.+?)(?:\s+\[after (#[0-9]+(?:,\s*#[0-9]+)*)\])?$/i);
    if (!match || !match[3] || match[3].length > 240)
      throw new Error("Invalid task title");
    const title = match[3];
    const prior = previous.find((t) => t.title === title && !ids.has(t.id));
    const id = match[1] ? Number(match[1]) : prior?.id ?? ++next;
    if (!Number.isSafeInteger(id) || id < 1 || ids.has(id))
      throw new Error("Duplicate or invalid task ID");
    next = Math.max(next, id);
    const before = previous.find((t) => t.id === id);
    const needs = match[4]?.split(/,\s*/).map((v) => Number(v.slice(1))) ?? before?.needs ?? [];
    const state = match[2] ? "blocked" : item.status === "completed" ? "done" : item.status === "in_progress" ? "active" : "pending";
    if (needs.some((n) => !ids.has(n) || (state === "done" || state === "active") && ids.get(n)?.state !== "done")) {
      throw new Error("Dependencies must precede the task and finish first");
    }
    if (before?.state === "done" && state !== "done")
      throw new Error("Completed work cannot be reopened");
    ids.set(id, { id, title, state, needs });
  }
  if (previous.some((t) => !ids.has(t.id)))
    throw new Error("Keep existing task IDs");
  return [...ids.values()];
}
function describe(s) {
  if (!s)
    return "";
  const roles = s.agents.map((a) => a.role + (a.active && s.active ? " started" : " last seen")).join(", ");
  return [
    s.steps.length ? "Automatic checklist (saved, no continuation)" : "",
    ...s.steps.map((t) => "#" + t.id + " " + t.state + " " + t.title + (t.needs.length ? " after " + t.needs.join(",") : "")),
    roles && "Observed agents \xB7 " + roles,
    (s.failure ?? s.previousFailure) !== undefined && "Last observed failure \xB7 exit " + (s.failure ?? s.previousFailure)
  ].filter(Boolean).join(`
`);
}
async function observe(o, input) {
  const event = input.hook_event_name;
  const turn = safe(input.turn_id);
  const agent = safe(input.agent_id);
  const tool = input.tool_name;
  const plan = (event === "PostToolUse" || event === "PreToolUse") && tool === "update_plan" && !input.agent_id;
  const response = isRecord(input.tool_response) ? input.tool_response : {};
  const code = response.exit_code ?? response.exitCode;
  const failed = event === "PostToolUse" && ["Bash", "shell", "exec_command", "shell_command"].includes(String(tool)) && typeof code === "number" && Number.isSafeInteger(code) && code !== 0;
  if (!turn || input.agent_id && !agent || event === "PostToolUse" && !plan && !failed)
    return;
  if (event !== "UserPromptSubmit" && event !== "Stop" && event !== "Interrupt" && !plan && !failed && !(agent && (event === "SubagentStart" || event === "SubagentStop")))
    return;
  const path = file(o);
  mkdirSync2(dir(), { recursive: true, mode: 448 });
  if (contained(path, dir()) !== path || contained(path + ".lock", dir()) !== path + ".lock")
    return;
  return withLock(path + ".lock", () => {
    const s = snapshot(o) ?? { version: 1, revision: 0, turn, active: true, updated: 0, steps: [], agents: [], seen: [] };
    if (event === "UserPromptSubmit") {
      if (s.turn === turn && s.revision)
        return;
      s.turn = turn;
      s.active = true;
      s.agents = s.agents.map((a) => ({ ...a, active: false }));
      if (s.failure !== undefined)
        s.previousFailure = s.failure;
      delete s.pending;
      s.editing = input.editing === true;
      delete s.failure;
      s.seen = [];
    } else if (!s.active || !agent && s.turn !== turn)
      return;
    else if (event === "Stop" || event === "Interrupt")
      s.active = false;
    else if (plan) {
      const call = safe(input.tool_use_id);
      if (!call || s.seen.includes(call) || !isRecord(input.tool_input))
        return;
      if (input.expected !== undefined && input.expected !== s.revision)
        throw new Error("Stale progress revision");
      if (event === "PreToolUse") {
        s.pending = call;
      } else {
        if (s.pending && s.pending !== call)
          return;
        const first = !s.seen.some((id) => !id.startsWith("stop:"));
        if (first)
          delete s.managedId;
        s.steps = checklist(input.tool_input.plan, s.editing || !first ? s.steps : []);
        s.seen = [...s.seen.slice(-99), call];
        if (s.pending)
          s.pending = "closed";
      }
    } else if (failed)
      s.failure = code;
    else if (agent) {
      const prior = s.agents.find((a) => a.id === agent);
      if (prior && !prior.active && event === "SubagentStart" && s.seen.includes("stop:" + agent))
        return;
      if (event === "SubagentStop")
        s.seen = [...s.seen.slice(-99), "stop:" + agent];
      s.agents = [
        ...s.agents.filter((a) => a.id !== agent).slice(-31),
        { id: agent, role: safe(input.agent_type) || prior?.role || "agent", active: event === "SubagentStart" }
      ];
    }
    s.revision++;
    s.updated = Date.now();
    const run = event === "PreToolUse" ? undefined : read(o).runs.at(-1);
    if (run?.phase === "running")
      s.managedId = run.id;
    save(o, s);
    if (event === "PreToolUse")
      return;
    const accepted = plan && event === "PostToolUse";
    try {
      return publish(o, s, run, accepted);
    } catch {
      return;
    }
  }, 400);
}

// servers/tree-stamp.ts
import { copyFileSync, existsSync as existsSync2, mkdirSync as mkdirSync3, mkdtempSync, rmSync as rmSync2, statSync as statSync2, utimesSync } from "fs";
import { tmpdir } from "os";
import { join as join6, resolve as resolve4 } from "path";
var gitLimit = { ms: 3000 };
var NOT_THE_PROJECT = ["[.]claude/worktrees/**", "[.]claude/agent-memory/**", "[.]omca/state/**", "[.]omca/evidence/**"];
var UNFINISHED = Symbol("unfinished");
async function git(cwd, args, env = {}) {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true
  });
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(UNFINISHED), gitLimit.ms);
  });
  const finished = Promise.all([new Response(proc.stdout).text(), proc.exited]).then(([stdout, code]) => code === 0 ? stdout.trim() : null);
  try {
    const result = await Promise.race([finished, timeout]);
    if (result === UNFINISHED)
      proc.kill();
    return result;
  } finally {
    clearTimeout(timer);
  }
}
async function stampWith(root, scratch) {
  const paths = await git(root, ["rev-parse", "--git-path", "index", "--git-path", "objects"]);
  if (typeof paths !== "string")
    return paths;
  const [index, objects] = paths.split(/\r?\n/);
  if (index === undefined || objects === undefined)
    return null;
  mkdirSync3(join6(scratch, "objects"));
  const realIndex = resolve4(root, index);
  if (existsSync2(realIndex)) {
    const copy = join6(scratch, "index");
    copyFileSync(realIndex, copy);
    const { atime, mtime } = statSync2(realIndex);
    utimesSync(copy, atime, mtime);
  }
  const env = {
    GIT_INDEX_FILE: join6(scratch, "index"),
    GIT_OBJECT_DIRECTORY: join6(scratch, "objects"),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: resolve4(root, objects)
  };
  const lfs = ["-c", `lfs.storage=${join6(scratch, "lfs")}`];
  const added = await git(root, [...lfs, "add", "-A", "--", ":/", ...NOT_THE_PROJECT.map((path) => `:(top,exclude)${path}`)], env);
  if (typeof added !== "string")
    return added;
  const dropped = await git(root, [...lfs, "rm", "-r", "-q", "-f", "--cached", "--ignore-unmatch", "--", ...NOT_THE_PROJECT.map((path) => `:(top)${path}`)], env);
  return typeof dropped === "string" ? git(root, [...lfs, "write-tree"], env) : dropped;
}
async function workingTreeStamp(root) {
  try {
    const scratch = mkdtempSync(join6(tmpdir(), "omca-stamp-"));
    try {
      return await stampWith(root, scratch);
    } finally {
      rmSync2(scratch, { recursive: true, force: true });
    }
  } catch {
    return null;
  }
}
var UNCHECKED_TREE = "The current code could not be checked against the code that passed, because git did not finish reading the working tree.";
async function compareTree(root, passed) {
  if (passed.tree === "")
    return passed.treeUnfinished ? "unfinished" : "matches";
  const now = await workingTreeStamp(root);
  if (now === UNFINISHED)
    return "unfinished";
  if (now !== passed.tree)
    return "changed";
  return passed.treeUnfinished ? "unfinished" : "matches";
}

// servers/codex/commands.ts
var checks = new Map([
  ["test", ["just", "test"]],
  ["ci", ["just", "ci"]],
  ["bun", ["bun", "test"]],
  ["typecheck", ["just", "typecheck"]],
  ["lint", ["just", "lint"]]
]);
var stamp = (o) => workingTreeStamp(o.root);
function text(s) {
  if (!s?.trim() || s.length > 2048 || [...s].some((c) => c.charCodeAt(0) < 32))
    throw new Error("Expected a short single line");
  return s.trim();
}
function active(r) {
  if (!r || r.phase !== "running")
    throw new Error("No running OMCA work");
  return r;
}
function openTasks(run) {
  return run.tasks.some((t) => t.state === "active" || t.state === "pending");
}
async function finalTree(o, run) {
  const check = run?.checks.at(-1);
  if (!check?.final || check.code !== 0 || !check.tree && !check.treeUnfinished)
    return;
  return compareTree(o.root, check);
}
async function command(o, [action, arg, ...rest]) {
  if (o.session !== o.thread)
    throw new Error("Only the native coordinator owns a run");
  const runs = read(o).runs;
  const current = runs.at(-1);
  if (action === "track") {
    const saved = snapshot(o);
    const disabled = process.env.OMCA_DISABLED_HOOKS;
    if (current?.phase === "running" || !saved?.active || saved.pending || isHookDisabled(disabled, "codex") || isHookDisabled(disabled, "tracking")) {
      throw new Error("No automatic tracking turn available");
    }
    const call = crypto.randomUUID();
    const sidebar = await observe(o, {
      hook_event_name: "PostToolUse",
      tool_name: "update_plan",
      turn_id: saved.turn,
      expected: saved.revision,
      tool_use_id: call,
      tool_input: { plan: JSON.parse(arg ?? "") }
    });
    if (!snapshot(o)?.seen.includes(call))
      throw new Error("Tracking unavailable");
    return sidebar ? "Checklist saved. " + sidebar : "Checklist saved";
  }
  if (action === "history")
    return runs.map((r) => ({ id: r.id, title: r.title, status: summary(r) }));
  if (action === "status" || action === "handoff") {
    const run = arg ? runs.find((r) => r.id === arg) : current;
    if (arg && !run)
      throw new Error("Unknown run");
    const tree = await finalTree(o, run);
    const evidence = tree === "matches" ? "matching tree" : tree === "unfinished" ? "unchecked, because git did not finish" : "historical or missing";
    return { status: summary(run), evidence, run };
  }
  if (action === "compare") {
    const before = runs.find((r) => r.id === arg);
    const after = rest[0] ? runs.find((r) => r.id === rest[0]) : current;
    if (!before || !after)
      throw new Error("Unknown run");
    return [before, after].map((r) => ({
      id: r.id,
      status: summary(r),
      review: r.review,
      check: r.checks.at(-1),
      gaps: r.tasks.filter((t) => t.state !== "done")
    }));
  }
  if (action === "check") {
    const run = active(current);
    const argv = checks.get(text(arg));
    if (!argv)
      throw new Error("Choose test, ci, bun, typecheck or lint");
    await mutate(o, (all) => {
      const latest = active(all.at(-1));
      if (latest.id !== run.id || latest.revision !== run.revision)
        throw new Error("Run changed before check");
      if (latest.checks.some((check) => check.code === null))
        throw new Error("A check is still unresolved. Wait for it or abandon an interrupted run.");
      latest.checks.push({ command: argv.join(" "), code: null, tree: "", final: !openTasks(latest), at: new Date().toISOString() });
      latest.revision++;
    });
    const before = await stamp(o);
    const started = performance.now();
    let code;
    let failure;
    try {
      const proc = Bun.spawn(argv, { cwd: o.root, stdin: "ignore", stdout: "inherit", stderr: "inherit" });
      code = await proc.exited;
    } catch (error) {
      code = "unavailable";
      failure = error;
    }
    const elapsedMs = Math.round(performance.now() - started);
    const after = await stamp(o);
    await mutate(o, (all) => {
      const latest = all.find((candidate) => candidate.id === run.id);
      if (!latest)
        throw new Error("Missing run for check");
      const entry = latest.checks[run.checks.length];
      if (!entry || entry.code !== null)
        throw new Error("Missing check reservation");
      entry.code = code;
      entry.elapsedMs = elapsedMs;
      const isCurrent = code !== "unavailable" && latest.revision === run.revision + 1;
      const [first, second] = before === UNFINISHED ? [after, after] : after === UNFINISHED ? [before, before] : [before, after];
      entry.tree = isCurrent && typeof first === "string" && first === second ? first : "";
      if (isCurrent && (before === UNFINISHED || after === UNFINISHED))
        entry.treeUnfinished = true;
      latest.revision++;
    });
    if (code === "unavailable")
      throw failure;
    if (code !== 0)
      throw new Error("Check exited " + code);
    return summary(read(o).runs.at(-1));
  }
  const tree = action === "finish" ? await finalTree(o, current) : undefined;
  await mutate(o, (all) => {
    const last = all.at(-1);
    if (last?.id !== current?.id || last?.revision !== current?.revision)
      throw new Error("Concurrent run change");
    if (action === "start") {
      if (last && ["paused", "running"].includes(last.phase))
        throw new Error("A run is already open");
      if (!rest.length || rest.length > 100)
        throw new Error("Supply 1 to 100 tasks");
      all.push({
        id: crypto.randomUUID(),
        title: text(arg),
        phase: "running",
        revision: 1,
        rounds: 0,
        stalls: 0,
        seen: 0,
        tasks: rest.map((title) => ({ title: text(title), state: "pending", needs: [], note: "" })),
        checks: [],
        review: ""
      });
      return;
    }
    if (action === "resume" && last?.phase === "paused") {
      last.phase = "running";
      last.rounds = last.stalls = 0;
      last.revision++;
      return;
    }
    const run = action === "abandon" && last?.phase === "paused" ? last : active(last);
    if (action === "abandon") {
      run.phase = "partial";
      run.review = text(arg);
      for (const task of run.tasks) {
        if (task.state === "done" || task.state === "blocked")
          continue;
        task.state = "blocked";
        task.note = run.review;
      }
    } else if (action === "pause")
      run.phase = "paused";
    else if (action === "finish") {
      if (openTasks(run))
        throw new Error("Open tasks remain");
      if (run.checks.some((entry) => entry.code === null))
        throw new Error("An unresolved check prevents completion");
      if (tree !== "matches" && tree !== "unfinished") {
        throw new Error("Run a passing check on the current tree after completing or blocking every task");
      }
      run.review = text(arg);
      run.phase = run.tasks.some((t) => t.state === "blocked") ? "partial" : "complete";
    } else {
      const id = Number(arg);
      const task = run.tasks[id - 1];
      if (!task || !Number.isInteger(id) || ["done", "blocked"].includes(task.state))
        throw new Error("Expected an open task number");
      if (action === "needs" && task.state === "pending") {
        const needs = [...new Set(rest.map(Number))];
        if (!needs.length || needs.some((n) => !Number.isInteger(n) || n < 1 || n >= id))
          throw new Error("Dependencies must precede the task");
        task.needs = needs;
      } else if (action === "block") {
        task.state = "blocked";
        task.note = text(rest[0]);
      } else {
        if (task.needs.some((n) => run.tasks[n - 1]?.state !== "done"))
          throw new Error("Unfinished dependency");
        if (action === "begin" && task.state === "pending")
          task.state = "active";
        else if (action === "done" && task.state === "active") {
          task.state = "done";
          task.note = text(rest[0]);
        } else
          throw new Error("Invalid task transition");
      }
    }
    run.revision++;
  });
  const result = summary(read(o).runs.at(-1));
  return tree === "unfinished" ? `${result}. ${UNCHECKED_TREE}` : result;
}

// servers/codex/run.ts
if (import.meta.main) {
  try {
    const o = owner(process.cwd(), process.env.CODEX_SESSION_ID, process.env.CODEX_THREAD_ID);
    console.log(JSON.stringify(await command(o, Bun.argv.slice(2))));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
export {
  command
};
