import { markerPath } from "../src/core/omca-paths.ts";
import { isRecord } from "../src/core/tool-input.ts";
import type { Features } from "./dispatch.ts";
import { type Host, reason } from "./host.ts";

/** Whether the model can call the task tools now. A client that cannot say counts as without them. */
export async function hasTaskTools(host: Host): Promise<boolean> {
  try {
    const names = new Set((await host.tool.list()).map((tool) => tool.name));
    return names.has("TaskCreate") && names.has("TaskUpdate");
  } catch (error) {
    host.log(`omca could not list the tools: ${reason(error)}`);
    return false;
  }
}

// `OMCA_TASK_LIST_OWNER` is `<session id>:<list id>`: the session the mod named the list for, kept
// current through `/clear` and `/resume`. The variables outlive a reload of the mod, and a process
// started from a session inherits both under a session id of its own, so it can tell a handed-down
// list from its own.
type Owner = { sessionId: string; list: string };

function ownerOf(value: string | undefined): Owner | undefined {
  const at = value?.indexOf(":") ?? -1;
  return value === undefined || at <= 0 ? undefined : { sessionId: value.slice(0, at), list: value.slice(at + 1) };
}

/** The list the mod named for this session, or undefined where the variable is someone else's. */
export async function ownList(host: Host): Promise<string | undefined> {
  const [list, owner, sessionId] = await Promise.all([host.env.CLAUDE_CODE_TASK_LIST_ID(), host.env.OMCA_TASK_LIST_OWNER(), host.session.id()]);
  const parsed = ownerOf(owner);
  return list !== undefined && parsed?.list === list && parsed.sessionId === sessionId ? list : undefined;
}

/** What a session's marker recorded: the list it used and, where an OMCA that keeps it wrote the marker, its own list or null. */
export async function readMarked(host: Host, root: string, sessionId: string): Promise<{ used: string | undefined; own: string | null | undefined } | undefined> {
  const path = markerPath(root, sessionId);
  if (path === undefined) return undefined;
  try {
    if (!(await host.fs.exists(path))) return undefined;
    const marker: unknown = JSON.parse(await host.fs.read(path));
    if (!isRecord(marker)) return undefined;
    const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);
    return { used: text(marker["task_list"]), own: "own_task_list" in marker ? (text(marker["own_task_list"]) ?? null) : undefined };
  } catch (error) {
    host.log(`omca could not read the marker of session ${sessionId}: ${reason(error)}`);
    return undefined;
  }
}

// The list an older OMCA named for a whole checkout, `omca-<checkout name>-<8 hex characters>`.
const CHECKOUT_LIST = /^omca-[\w-]+-[0-9a-f]{8}$/;

const GIT_ENV = { LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0" };

async function otherWorktrees(host: Host, root: string): Promise<string[]> {
  try {
    const { exitCode, stdout } = await host.process.run(["git", "-C", root, "worktree", "list", "--porcelain"], { env: GIT_ENV, timeoutMs: 5_000 });
    if (exitCode !== 0) return [];
    return stdout.split("\n").flatMap((line) => (line.startsWith("worktree ") ? [line.slice("worktree ".length)] : [])).filter((other) => other !== root);
  } catch (error) {
    host.log(`omca could not list the worktrees of ${root}: ${reason(error)}`);
    return [];
  }
}

// A marker sits under the root it was written at, which a move into a worktree changes.
async function markedAnywhere(host: Host, sessionId: string): ReturnType<typeof readMarked> {
  const root = await host.session.root();
  const here = await readMarked(host, root, sessionId);
  if (here !== undefined) return here;
  for (const other of await otherWorktrees(host, root)) {
    const there = await readMarked(host, other, sessionId);
    if (there !== undefined) return there;
  }
  return undefined;
}

/**
 * A session's list: the one the mod named for it, else, for a session that only ever used a list
 * someone set, that list; a new session takes its id. A marker without `own_task_list` is an older
 * OMCA's, and the checkout-wide list it named is not followed either, since every session shared it.
 */
async function listFor(host: Host, sessionId: string): Promise<string> {
  const marked = await markedAnywhere(host, sessionId);
  if (marked?.own === undefined) return sessionId;
  const used = marked.used === undefined || CHECKOUT_LIST.test(marked.used) ? undefined : marked.used;
  return marked.own ?? used ?? sessionId;
}

async function claim(host: Host, sessionId: string, list: string): ReturnType<Host["nameTaskList"]> {
  const named = await host.nameTaskList(list);
  return named.deny === undefined ? host.ownTaskList(`${sessionId}:${list}`) : named;
}

// A value someone set stays, since it may be an organization's: the session then refuses by name
// rather than overriding it. The named list lets a run outlive `/clear`, which keeps the process and
// its variables. The client reads the variable each time it builds the tool list, and under `claude -p`
// that list catches up only after this hook, so presence is judged per turn.
export const taskTools: Features = {
  "session.start": {
    async post(host) {
      const [tools, list, owner, sessionId] = await Promise.all([
        host.env.CLAUDE_CODE_ENABLE_TODO_TOOLS(),
        host.env.CLAUDE_CODE_TASK_LIST_ID(),
        host.env.OMCA_TASK_LIST_OWNER(),
        host.session.id(),
      ]);
      const parsed = ownerOf(owner);
      const isUnset = list === undefined || list === "";
      const isHandedDown = !isUnset && parsed?.list === list && parsed.sessionId !== sessionId;
      const answers = await Promise.all([
        ...(tools === undefined || tools === "" ? [host.enableTaskTools()] : []),
        ...(isUnset || isHandedDown ? [listFor(host, sessionId).then((id) => claim(host, sessionId, id))] : []),
      ]);
      for (const { deny } of answers) if (deny !== undefined) host.log(`omca could not set up the task list: ${deny}`);
      return undefined;
    },
  },
  // `/resume` of a saved session moves to that session's list; `/clear`, a branch and a rewind keep this one.
  "session.load": {
    async post(host, e, result) {
      if (result.id === undefined) return undefined;
      const [list, owner] = await Promise.all([host.env.CLAUDE_CODE_TASK_LIST_ID(), host.env.OMCA_TASK_LIST_OWNER()]);
      if (list === undefined || ownerOf(owner)?.list !== list) return undefined;
      const isResume = e.id !== undefined && e.messages === undefined;
      const next = isResume ? await listFor(host, result.id) : list;
      const { deny } = next === list ? await host.ownTaskList(`${result.id}:${list}`) : await claim(host, result.id, next);
      if (deny !== undefined) host.log(`omca could not move the task list to the swapped-in session: ${deny}`);
      return undefined;
    },
  },
};
