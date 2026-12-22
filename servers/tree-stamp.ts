import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Evidence } from "../src/core/evidence.ts";
import { NOT_A_REPOSITORY } from "./io.ts";

// The stamp runs on every evidence_log, so a repository that hashes slowly costs a bounded wait and no stamp.
export const gitLimit = { ms: 3000 };
// Claude Code keeps subagent worktrees here, and a repository that tracks .claude/ would read one as a change.
// A wildcard in the first component avoids git add rejecting an explicitly ignored state directory.
const NOT_THE_PROJECT = [".claude/worktrees", "[.]omca/state/**", "[.]omca/evidence/**"].map((path) => ":(top,exclude)" + path);

async function git(cwd: string, args: readonly string[], env: Record<string, string> = {}): Promise<string | null> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    timeout: gitLimit.ms,
    windowsHide: true,
  });
  const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return code === 0 ? stdout.trim() : null;
}

/** The stamp of a repository git could not finish reading, kept apart from having no repository. */
export const UNFINISHED = Symbol("unfinished");
type TreeStamp = string | null | typeof UNFINISHED;

// Git decides, because it passes over a stray `.git` directory. LC_ALL keeps its answer in English.
async function hasNoRepository(root: string): Promise<boolean> {
  try {
    const proc = Bun.spawn(["git", "rev-parse"], {
      cwd: root,
      env: { ...process.env, LC_ALL: "C" },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
      timeout: gitLimit.ms,
      windowsHide: true,
    });
    return NOT_A_REPOSITORY.test(await new Response(proc.stderr).text());
  } catch {
    return true;
  }
}

/** Null with no repository to stamp, and `UNFINISHED` when git gave no answer about one. */
const withoutPaths = async (root: string): Promise<TreeStamp> => ((await hasNoRepository(root)) ? null : UNFINISHED);

async function stampWith(root: string, scratch: string): Promise<TreeStamp> {
  const paths = await git(root, ["rev-parse", "--git-path", "index", "--git-path", "objects"]);
  if (paths === null) return withoutPaths(root);
  const [index, objects] = paths.split(/\r?\n/);
  if (index === undefined || objects === undefined) return UNFINISHED;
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
  if ((await git(root, [...lfs, "add", "-A", "--", ":/", ...NOT_THE_PROJECT], env)) === null) return UNFINISHED;
  return (await git(root, [...lfs, "write-tree"], env)) ?? UNFINISHED;
}

/**
 * The tree hash of `root` as `git add -A` would record it, so uncommitted and untracked work counts
 * and ignored files and OMCA runtime state do not. A scratch index, object directory and LFS storage leave the user's
 * staging area and both object stores untouched. Null outside a repository or when git is missing,
 * and `UNFINISHED` when git fails or runs out of time in one. It never throws, because evidence must
 * log whether or not a stamp can be made.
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
    return withoutPaths(root);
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
 */
export async function compareTree(root: string, passed: Pick<Evidence, "tree" | "treeUnfinished">): Promise<"matches" | "changed" | "unfinished"> {
  if (passed.treeUnfinished) return "unfinished";
  if (passed.tree === "") return "matches";
  const now = await workingTreeStamp(root);
  if (now === UNFINISHED) return "unfinished";
  return now === passed.tree ? "matches" : "changed";
}
