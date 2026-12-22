import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { gitLimit } from "../../servers/tree-stamp.ts";
import { fakeExec, removeExecDir } from "./fake-exec.ts";
import { setPath } from "./spec-env.ts";

/**
 * Runs `body` with a `git` first on PATH that never answers `hangsOn`, by default `git add`, the call
 * that reads the working tree, and passes every other call to the real git. With `whileExists`, it
 * hangs only while that file is there. The stamp's limit is
 * short meanwhile, so nothing waits out the product's.
 */
export async function withSlowGit<T>(body: () => Promise<T>, hangsOn = "add", whileExists?: string): Promise<T> {
  const path = process.env.PATH ?? "";
  const { ms } = gitLimit;
  const dir = mkdtempSync(join(tmpdir(), "omca-slow-git-"));
  try {
    fakeExec(dir, "git", `
      const args = process.argv.slice(2);
      if (args.includes(${JSON.stringify(hangsOn)}) && ${whileExists === undefined ? "true" : `require("node:fs").existsSync(${JSON.stringify(whileExists)})`}) setInterval(() => {}, 60_000);
      else process.exit(Bun.spawnSync([${JSON.stringify(Bun.which("git"))}, ...args], { stdio: ["inherit", "inherit", "inherit"] }).exitCode);
    `);
    setPath(`${dir}${delimiter}${path}`);
    gitLimit.ms = 300;
    return await body();
  } finally {
    gitLimit.ms = ms;
    setPath(path);
    await removeExecDir(dir);
  }
}
