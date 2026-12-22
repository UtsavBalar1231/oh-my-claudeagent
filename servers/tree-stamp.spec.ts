import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withSlowGit } from "../tests/fixtures/slow-git.ts";
import { gitLimit, UNFINISHED, workingTreeStamp } from "./tree-stamp.ts";

gitLimit.ms = 60_000;

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const scratchDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "omca-stamp-spec-"));
  made.push(dir);
  return dir;
};

// A commit otherwise starts background maintenance, whose lock file comes and goes in the object store.
function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", "-c", "user.email=spec@example.invalid", "-c", "user.name=spec", "-c", "core.autocrlf=false", "-c", "maintenance.auto=false", "-c", "gc.auto=0", ...args], { cwd });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

function repo(): string {
  const dir = scratchDir();
  git(dir, "init", "-q");
  writeFileSync(join(dir, ".gitignore"), "ignored.log\n");
  writeFileSync(join(dir, "a.txt"), "one\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
}

const objectFiles = (dir: string): string[] =>
  readdirSync(join(dir, ".git", "objects"), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));

describe("workingTreeStamp", () => {
  test("a clean checkout stamps as the commit's tree", async () => {
    const dir = repo();
    expect(await workingTreeStamp(dir)).toBe(git(dir, "rev-parse", "HEAD^{tree}"));
  });

  test("an uncommitted edit changes the stamp, and reverting it restores the stamp", async () => {
    const dir = repo();
    const clean = await workingTreeStamp(dir);
    writeFileSync(join(dir, "a.txt"), "two\n");
    expect(await workingTreeStamp(dir)).not.toBe(clean);
    writeFileSync(join(dir, "a.txt"), "one\n");
    expect(await workingTreeStamp(dir)).toBe(clean);
  });

  test("a same-size edit that keeps the time of the last index write still changes the stamp", async () => {
    const dir = repo();
    git(dir, "config", "core.trustctime", "false");
    const past = new Date(Date.now() - 100_000);
    utimesSync(join(dir, "a.txt"), past, past);
    git(dir, "add", "a.txt");
    utimesSync(join(dir, ".git", "index"), past, past);
    const clean = await workingTreeStamp(dir);
    writeFileSync(join(dir, "a.txt"), "two\n");
    utimesSync(join(dir, "a.txt"), past, past);
    expect(await workingTreeStamp(dir)).not.toBe(clean);
  });

  test("an untracked file changes the stamp", async () => {
    const dir = repo();
    const clean = await workingTreeStamp(dir);
    writeFileSync(join(dir, "b.txt"), "new\n");
    expect(await workingTreeStamp(dir)).not.toBe(clean);
  });

  test("an ignored file leaves the stamp alone", async () => {
    const dir = repo();
    const clean = await workingTreeStamp(dir);
    writeFileSync(join(dir, "ignored.log"), "noise\n");
    expect(await workingTreeStamp(dir)).toBe(clean);
  });

  test("stamping leaves the real index and object store untouched", async () => {
    const dir = repo();
    writeFileSync(join(dir, "b.txt"), "new\n");
    const index = readFileSync(join(dir, ".git", "index"));
    const objects = objectFiles(dir);
    await workingTreeStamp(dir);
    expect(readFileSync(join(dir, ".git", "index")).equals(index)).toBe(true);
    expect(objectFiles(dir)).toEqual(objects);
  });

  test.skipIf(Bun.which("git-lfs") === null)("a dirty LFS file stamps as a real add would and leaves the LFS store untouched", async () => {
    const dir = repo();
    git(dir, "lfs", "install", "--local");
    git(dir, "lfs", "track", "*.bin");
    writeFileSync(join(dir, "asset.bin"), "one\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "asset");
    const lfsStore = (): string[] => readdirSync(join(dir, ".git", "lfs"), { recursive: true, encoding: "utf8" }).toSorted();
    const before = lfsStore();
    writeFileSync(join(dir, "asset.bin"), "two\n");
    const stamp = await workingTreeStamp(dir);
    expect(lfsStore()).toEqual(before);
    git(dir, "add", "-A");
    expect(stamp).toBe(git(dir, "write-tree"));
  });

  test("a linked worktree stamps its own files", async () => {
    const dir = repo();
    const linked = join(scratchDir(), "linked");
    git(dir, "worktree", "add", "-q", linked, "-b", "side");
    const clean = await workingTreeStamp(linked);
    expect(clean).toBe(git(dir, "rev-parse", "HEAD^{tree}"));
    writeFileSync(join(linked, "c.txt"), "side\n");
    expect(await workingTreeStamp(linked)).not.toBe(clean);
    expect(await workingTreeStamp(dir)).toBe(clean);
  });

  test("a subdirectory stamps the whole repository", async () => {
    const dir = repo();
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "d.txt"), "deep\n");
    expect(await workingTreeStamp(join(dir, "sub"))).toBe(await workingTreeStamp(dir));
  });

  test("a Claude Code worktree under an unignored .claude leaves the stamp alone", async () => {
    const dir = repo();
    const clean = await workingTreeStamp(dir);
    git(dir, "worktree", "add", "-q", join(dir, ".claude", "worktrees", "agent-a"), "-b", "agent-a");
    expect(await workingTreeStamp(dir)).toBe(clean);
  });

  test.each([".claude/", ".claude/worktrees/", ""])("with %p in .gitignore, an existing .claude keeps the stamp, and its worktrees and agent memory leave it alone", async (ignored) => {
    const dir = repo();
    writeFileSync(join(dir, ".gitignore"), `ignored.log\n${ignored}\n`);
    const clean = await workingTreeStamp(dir);
    expect(clean).toMatch(/^[0-9a-f]{40}$/);
    mkdirSync(join(dir, ".claude", "agent-memory", "reviewer"), { recursive: true });
    writeFileSync(join(dir, ".claude", "agent-memory", "reviewer", "MEMORY.md"), "note\n");
    git(dir, "worktree", "add", "-q", join(dir, ".claude", "worktrees", "agent-a"), "-b", "agent-a");
    expect(await workingTreeStamp(dir)).toBe(clean);
    git(dir, "add", "-A", "--", ":/", ":(exclude)[.]claude/worktrees");
    git(dir, "commit", "-qm", "memory");
    expect(await workingTreeStamp(dir)).toBe(clean);
    writeFileSync(join(dir, "a.txt"), "changed\n");
    expect(await workingTreeStamp(dir)).not.toBe(clean);
  });

  test("a repository with no commits and no files stamps as the empty tree", async () => {
    const dir = scratchDir();
    git(dir, "init", "-q");
    expect(await workingTreeStamp(dir)).toBe("4b825dc642cb6eb9a060e54bf8d69288fbee4904");
  });

  test("a directory outside any repository has no stamp", async () => {
    expect(await workingTreeStamp(scratchDir())).toBeNull();
  });

  test("a repository git is too slow for is unfinished, whichever call it hangs on, and one git fails on has no stamp", async () => {
    const dir = repo();
    expect(await withSlowGit(() => workingTreeStamp(dir))).toBe(UNFINISHED);
    expect(await withSlowGit(() => workingTreeStamp(dir), "rev-parse")).toBe(UNFINISHED);
    writeFileSync(join(dir, ".git", "index"), "not an index");
    expect(await workingTreeStamp(dir)).toBeNull();
  });


  describe("when the environment cannot make a stamp", () => {
    function expectStamp(dir: string, env: Record<string, string>, stamp: string): void {
      const script = `
        import { gitLimit, workingTreeStamp } from "./tree-stamp.ts";

gitLimit.ms = 60_000;
        Object.assign(process.env, ${JSON.stringify(env)});
        console.log(String(await workingTreeStamp(${JSON.stringify(dir)})));
      `;
      const child = Bun.spawnSync([process.execPath, "-e", script], { cwd: import.meta.dir });
      expect(child.exitCode).toBe(0);
      expect(child.stdout.toString().trim()).toBe(stamp);
    }

    test("a missing git gives no stamp instead of throwing", () => {
      const dir = repo();
      const missing = join(dir, "no-such-dir");
      expectStamp(dir, { PATH: missing, Path: missing }, "null");
    });

    test("a missing temp directory gives no stamp instead of throwing", () => {
      const dir = repo();
      const missing = join(dir, "no-such-dir");
      expectStamp(dir, { TMPDIR: missing, TEMP: missing, TMP: missing }, "null");
    });
  });
});

test("a verdict cannot invalidate itself through runtime writes in a project without ignore rules", async () => {
  const root = repo();
  const before = await workingTreeStamp(root);
  expect(before).toBeTruthy();
  for (const dir of ["state", "evidence"]) {
    mkdirSync(join(root, ".omca", dir), { recursive: true });
    writeFileSync(join(root, ".omca", dir, "runtime.json"), "{}");
  }
  expect(await workingTreeStamp(root)).toBe(before);
  writeFileSync(join(root, ".omca", "plan.md"), "new scope");
  expect(await workingTreeStamp(root)).not.toBe(before);
});
