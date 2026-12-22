import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Evidence } from "../src/core/evidence.ts";

// The stamp runs on every evidence_log, so a repository that hashes slowly costs a bounded wait and no stamp.
export const gitLimit = { ms: 3000 };
// Claude Code keeps subagent worktrees and agent memory in .claude/, and a repository that tracks it would read them as a change.
// A wildcard in the first component avoids git add rejecting an explicitly ignored directory.
const NOT_THE_PROJECT = ["[.]claude/worktrees/**", "[.]claude/agent-memory/**", "[.]omca/state/**", "[.]omca/evidence/**"];

/** The stamp of a repository git took too long to read. */
export const UNFINISHED = Symbol("unfinished");
type TreeStamp = string | null | typeof UNFINISHED;

/** What git printed, null when it failed, and `UNFINISHED` when it ran out of time. */
async function git(cwd: string, args: readonly string[], env: Record<string, string> = {}): Promise<TreeStamp> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  let timer: Timer | undefined;
  const timeout = new Promise<typeof UNFINISHED>((resolve) => {
    timer = setTimeout(() => resolve(UNFINISHED), gitLimit.ms);
  });
  // A wrapper script's child can hold the pipe open after the wrapper is killed, so a timeout waits for neither.
  const finished = Promise.all([new Response(proc.stdout).text(), proc.exited]).then(([stdout, code]) => (code === 0 ? stdout.trim() : null));
  try {
    const result = await Promise.race([finished, timeout]);
    if (result === UNFINISHED) proc.kill();
    return result;
  } finally {
    clearTimeout(timer);
  }
}

async function stampWith(root: string, scratch: string): Promise<TreeStamp> {
  const paths = await git(root, ["rev-parse", "--git-path", "index", "--git-path", "objects"]);
  if (typeof paths !== "string") return paths;
  const [index, objects] = paths.split(/\r?\n/);
  if (index === undefined || objects === undefined) return null;
  mkdirSync(join(scratch, "objects"));
  const realIndex = resolve(root, index);
  if (existsSync(realIndex)) {
    const copy = join(scratch, "index");
    copyFileSync(realIndex, copy);
    // git trusts a file's stat data only when the index is older than the file, so a fresh copy
    // would read a same-size edit from the second of the last index write as unchanged.
    const { atime, mtime } = statSync(realIndex);
    utimesSync(copy, atime, mtime);
  }
  const env = {
    GIT_INDEX_FILE: join(scratch, "index"),
    GIT_OBJECT_DIRECTORY: join(scratch, "objects"),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: resolve(root, objects),
  };
  // git-lfs keeps a copy of every version it cleans, and one the timeout kills leaves its partial
  // file. write-tree needs this too, because writing an index cleans a racily clean entry again.
  const lfs = ["-c", `lfs.storage=${join(scratch, "lfs")}`];
  const added = await git(root, [...lfs, "add", "-A", "--", ":/", ...NOT_THE_PROJECT.map((path) => `:(top,exclude)${path}`)], env);
  if (typeof added !== "string") return added;
  // The copied index still holds what a commit or an earlier git add put there.
  const dropped = await git(root, [...lfs, "rm", "-r", "-q", "-f", "--cached", "--ignore-unmatch", "--", ...NOT_THE_PROJECT.map((path) => `:(top)${path}`)], env);
  return typeof dropped === "string" ? git(root, [...lfs, "write-tree"], env) : dropped;
}

/**
 * The tree hash of `root` as `git add -A` would record it, so uncommitted and untracked work counts
 * and ignored files and OMCA runtime state do not. A scratch index, object directory and LFS storage leave the user's
 * staging area and both object stores untouched. Null outside a repository, or when git is missing
 * or fails, and `UNFINISHED` when it runs out of time. It never throws, because evidence must log
 * whether or not a stamp can be made.
 */
export async function workingTreeStamp(root: string): Promise<TreeStamp> {
  try {
    const scratch = mkdtempSync(join(tmpdir(), "omca-stamp-"));
    try {
      return await stampWith(root, scratch);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  } catch {
    return null;
  }
}

/** The ledger fields that record a stamp. */
export function treeFields(stamp: TreeStamp): { tree?: string; tree_unfinished?: true } {
  if (stamp === UNFINISHED) return { tree_unfinished: true };
  return stamp === null ? {} : { tree: stamp };
}

/** What a logging tool adds to its reply when the stamp is unfinished. */
export const unstampedNote = (stamp: TreeStamp): string =>
  stamp === UNFINISHED ? ". Git did not finish reading the working tree, so the entry does not record which code it covers." : "";

export const UNCHECKED_TREE = "The current code could not be checked against the code that passed, because git did not finish reading the working tree.";

/**
 * Whether the code is still what a passing entry covered. An entry logged with no stamp to make has
 * nothing to compare, so it matches; one whose stamp is unfinished, then or now, cannot be compared.
 * An entry with a stamp and `treeUnfinished` was read once around its check, so an equal tree does not
 * prove what the check ran on.
 */
export async function compareTree(root: string, passed: Pick<Evidence, "tree" | "treeUnfinished">): Promise<"matches" | "changed" | "unfinished"> {
  if (passed.tree === "") return passed.treeUnfinished ? "unfinished" : "matches";
  const now = await workingTreeStamp(root);
  if (now === UNFINISHED) return "unfinished";
  if (now !== passed.tree) return "changed";
  return passed.treeUnfinished ? "unfinished" : "matches";
}
