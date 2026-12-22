import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createContext } from "./core.ts";
import { cleanup, fixture, runNamed } from "./fixture.ts";
import { checks, shellOrPythonScripts, timingProblems } from "./tree.ts";

afterEach(cleanup);

describe("shipped file size", () => {
  test("a shipped file over 256 KiB fails, and an excluded one does not count", async () => {
    const big = "x".repeat(256 * 1024 + 1);
    const ctx = fixture({ "docs/huge.md": big, "tests/huge.txt": big, "CONTRIBUTING.md": big });
    expect(await runNamed(checks, "shipped file size", ctx)).toEqual({ status: "fail", detail: `docs/huge.md ships ${big.length} bytes, over 262144` });
  });

  test("a file at 256 KiB passes", async () => {
    const ctx = fixture({ "docs/edge.md": "x".repeat(256 * 1024) });
    expect(await runNamed(checks, "shipped file size", ctx)).toMatchObject({ status: "pass" });
  });
});

describe("test timing", () => {
  test.each([
    ["await Bun.sleep(50);", "sleeps for a fixed time"],
    ["setTimeout(done, 100);", "sets a timer"],
    ["const started = performance.now();", "measures time"],
    ["const elapsed = Date.now() - started;", "measures elapsed time"],
    ["const deadline = Date.now() + 5_000;", "polls against its own deadline"],
    ["while (Date.now() < end) step();", "polls against its own deadline"],
    ['test("a", async () => {}, 1_000);', "sets its own time limit"],
    ['test("a", { timeoutMs: 1_000 }, async () => {});', "sets its own time limit"],
    ["Atomics.wait(cell, 0, 0, 50);", "sleeps for a fixed time"],
    ["const t = Bun.nanoseconds();", "measures time"],
    ["setDefaultTimeout(60_000);", "sets its own time limit"],
    ["Bun.sleepSync(20);", "sleeps for a fixed time"],
  ])("%s is refused with its line", (line, why) => {
    const problems = timingProblems("a.spec.ts", `const ok = 1;\n${line}\n`);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toStartWith(`a.spec.ts:2 ${why}`);
  });

  test.each([
    ["a yield to the event loop", "await Bun.sleep(0);"],
    ["a fake program that sleeps", 'fakeExec(dir, "x", "await Bun.sleep(5000);");'],
    ["a comment", "// setTimeout( was here"],
    ["a clock value used as data", "mark(id, Date.now() + 1_000);"],
    ["a limit the product takes", "      }, 150),"],
    ["the start value of a reduce", "}, 0);"],
    ["a fake clock", "clock.setTimeout(done, 5);"],
    ["a deadline used as data", "write({ deadline: Date.now() });"],
    ["an age used as data", "write(Date.now() - 60_000);"],
    ["the shared wait", 'await until("the reply", () => replies.length === 1);'],
  ])("%s passes", (_name, line) => {
    expect(timingProblems("a.spec.ts", line)).toEqual([]);
  });

  test.each(["30_000", "500", "SLOW", "30 * 1000", "{ timeout: 1_000 }"])("a limit of %s after a test's body is refused, on the closing line or its own", (limit) => {
    expect(timingProblems("a.spec.ts", `  test("a", async () => {\n    run({\n    }, 5);\n\n    done();\n  }, ${limit});\n`)).toEqual([expect.stringMatching(/^a\.spec\.ts:6 sets its own time limit/)]);
    expect(timingProblems("a.spec.ts", `test(\n  "a",\n  async () => {\n    done();\n  },\n  ${limit},\n);\n`)).toEqual([expect.stringMatching(/^a\.spec\.ts:6 sets its own time limit/)]);
  });

  test("a call inside a test may end with a number or a named limit, and a backtick in a regex hides nothing", () => {
    expect(timingProblems("a.spec.ts", 'test("a", () => {\n  const sum = rows.reduce((n) => {\n    return n;\n  }, 1_000);\n  poll(() => {\n  }, POLL_MS);\n});\n')).toEqual([]);
    expect(timingProblems("a.spec.ts", "text.split(/(`[^`]*`|```)/);\nawait Bun.sleep(50);\nconst x = `a`;\n")).toEqual([expect.stringMatching(/^a\.spec\.ts:2 sleeps/)]);
  });

  test("a mod test takes test from the shared kit", () => {
    const line = 'import { expect, test } from "claude-code/testing";';
    expect(timingProblems("tests/mod/a.test.ts", line)).toEqual([expect.stringContaining("take it from ./kit.ts")]);
    expect(timingProblems("tests/mod/a.test.ts", "import * as kit from 'claude-code/testing';")).toHaveLength(1);
    expect(timingProblems("tests/mod/a.test.ts", 'import { expect } from "claude-code/testing";\nimport { test } from "./kit.ts";')).toEqual([]);
  });

  test("the check names every offending test file and leaves other files alone", async () => {
    const ctx = fixture({ "src/a.spec.ts": "await Bun.sleep(5);\n", "src/b.ts": "await Bun.sleep(5);\n" });
    expect(await runNamed(checks, "test timing", ctx)).toEqual({ status: "fail", detail: expect.stringMatching(/^src\/a\.spec\.ts:1 sleeps/) });
  });
});

describe("core imports", () => {
  test.each([
    ['import { readFileSync } from "node:fs";', "named import"],
    ["import * as path from 'node:path';", "namespace import"],
    ['import "node:fs";', "bare import"],
    ['const fs = await import("node:fs");', "dynamic import"],
    ['const fs = require("bun:sqlite");', "require"],
    ['import type { Stats } from "node:fs";', "type import"],
    ['export { x } from "bun:ffi";', "re-export"],
  ])("%s (%s) fails", async (line) => {
    const ctx = fixture({ "src/core/io.ts": `${line}\n` });
    expect(await runNamed(checks, "core imports", ctx)).toEqual({ status: "fail", detail: "src/core/io.ts imports node: or bun:" });
  });

  test("a spec, a relative import and a package named like a protocol are fine", async () => {
    const ctx = fixture({
      "src/core/io.spec.ts": 'import { test } from "bun:test";\nimport { readFileSync } from "node:fs";\n',
      "src/core/io.ts": 'import { path } from "./path.ts";\nconst note = "node:fs is not imported here";\n',
    });
    expect(await runNamed(checks, "core imports", ctx)).toMatchObject({ status: "pass" });
  });

  test("a node: import outside src/core is not this check's business", async () => {
    const ctx = fixture({ "servers/io.ts": 'import { readFileSync } from "node:fs";\n' });
    expect(await runNamed(checks, "core imports", ctx)).toMatchObject({ status: "pass" });
  });
});

describe("test file location", () => {
  test("a *.test.ts outside tests/mod fails and names the file", async () => {
    const ctx = fixture({ "src/core/path.test.ts": "export {};\n", "scripts/a.test.ts": "export {};\n" });
    expect(await runNamed(checks, "test file location", ctx)).toEqual({
      status: "fail",
      detail: "src/core/path.test.ts is a *.test.ts outside tests/mod/; scripts/a.test.ts is a *.test.ts outside tests/mod/",
    });
  });

  test("tests/mod holds *.test.ts and a *.spec.ts lives anywhere", async () => {
    const ctx = fixture({ "tests/mod/band.test.ts": "export {};\n", "src/core/path.spec.ts": "export {};\n" });
    expect(await runNamed(checks, "test file location", ctx)).toMatchObject({ status: "pass" });
  });
});

describe("shell and python scripts", () => {
  const check = (patch: Record<string, string>) => runNamed(checks, "shell and python scripts", fixture(patch));

  test("a tree without interpreter scripts passes", async () => {
    expect(await check({ "scripts/tool.ts": "#!/usr/bin/env bun\n" })).toEqual({ status: "pass", detail: "no tracked python, bash or sh script" });
  });

  test.each([
    "#!/bin/bash",
    "#!/bin/sh",
    "#!/usr/bin/env bash",
    "#!/usr/bin/env sh",
    "#!/usr/bin/env python3",
    "#!/usr/bin/python",
    "#!/usr/bin/env -S python3 -u",
    "#! /bin/bash -e",
  ])("a script with %p fails whatever its name", async (shebang) => {
    expect(await check({ "scripts/new-hook": `${shebang}\nexit 0\n` })).toEqual({
      status: "fail",
      detail: "scripts/new-hook is a python, bash or sh script",
    });
  });

  test.each(["servers/x.py", "scripts/hook.sh", "hooks/run.bash"])("%s fails with no shebang", async (path) => {
    expect(await check({ [path]: "print(1)\n" })).toEqual({ status: "fail", detail: `${path} is a python, bash or sh script` });
  });

  test.each(["#!/usr/bin/env bun", "#!/usr/bin/env node", "#!/usr/bin/env fish", "#!/bin/zsh", "echo bash", "# #!/bin/bash"])(
    "%p is not a python, bash or sh shebang",
    async (first) => {
      expect(await check({ "scripts/tool.ts": `${first}\n` })).toMatchObject({ status: "pass" });
    },
  );

  test("only an eval case's fixture.sh under tests/plugin-evals is exempt", async () => {
    const scaffold = "#!/usr/bin/env bash\nexit 0\n";
    expect(await check({ "tests/plugin-evals/context/case-a/fixture.sh": scaffold })).toMatchObject({ status: "pass" });
    expect(await check({ "tests/plugin-evals/context/case-a/setup.sh": scaffold })).toEqual({
      status: "fail",
      detail: "tests/plugin-evals/context/case-a/setup.sh is a python, bash or sh script",
    });
    expect(await check({ "tests/fixture.sh": scaffold })).toEqual({ status: "fail", detail: "tests/fixture.sh is a python, bash or sh script" });
  });

  test("the real tree has no python, bash or sh script", () => {
    expect(shellOrPythonScripts(createContext(join(import.meta.dir, "..", "..")))).toEqual([]);
  });
});
