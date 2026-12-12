import { describe, expect, test } from "bun:test";
import {
  blankQuotedSpans,
  classifierNote,
  exitCodeOf,
  failureExitCode,
  isVerificationCommand,
  outputTail,
  plainCheckType,
  quotableCommand,
} from "./verification.ts";

describe("isVerificationCommand", () => {
  test.each([
    "just test",
    "just ci",
    "just fmt-check",
    "just typecheck",
    "just build",
    "just validate",
    "just validate --check mcp",
    "just check",
    "just test-hooks",
    "just lint-css",
    "npm test",
    "bun test",
    "pnpm run lint",
    "yarn run build",
    "pytest -q",
    "cargo clippy",
    "go vet ./...",
    "make check",
    "bats tests/bats",
    "tsc --noEmit",
    "ruff check servers/",
    "shellcheck scripts/x.sh",
    "cd servers && uv run --project . pytest -q",
    "git status; just test",
    "(bun test)",
    "true | npm test",
    "  just test",
    "npm.cmd test",
    "bun.exe test",
    "pnpm.cmd run lint",
    "yarn.cmd run build",
    "just.exe test-hooks",
    "pytest.exe -q",
    "cargo.exe clippy",
    "go.exe vet ./...",
    "make.exe check",
    "bats.exe tests",
    "tsc.cmd --noEmit",
    "ruff.exe check .",
    "shellcheck.exe x.sh",
    "uv.exe run pytest",
    "cd C:\\repo; npm.cmd test",
    "& npm.cmd test",
    "cd x && bun.exe test",
  ])("records %p", (command) => {
    expect(isVerificationCommand(command)).toBe(true);
  });

  test.each([
    "ls -la",
    "just fmt",
    "just build-and-deploy",
    "just release 2.19.0",
    "just testing",
    "npm install",
    "bun run dev",
    "grep --include=pytest -r x .",
    "echo just test",
    'echo "npm test"',
    "printf '%s' 'just test'",
    'git commit -m "make npm test pass"',
    "git commit -m 'run just test before merging'",
    'gh pr create --body "ran just ci; all green"',
    "npm.cmdx test",
    "bun.exe run dev",
    "npm.cmd install",
    "just.exe fmt",
    "Write-Host 'npm.cmd test'",
    'Write-Host "bun.exe test"',
    "git commit -m 'run npm.cmd test first'",
    "echo bun.exe test",
  ])("ignores %p", (command) => {
    expect(isVerificationCommand(command)).toBe(false);
  });

  test("a runner after a quoted mention still records", () => {
    expect(isVerificationCommand('git commit -m "wip" && npm test')).toBe(true);
  });
});

describe("classifierNote", () => {
  test("names the tool and keeps one fixed sentence", () => {
    expect(classifierNote("Bash")).toBe(
      "This Bash call ran one of this repository's own verification runners (test, lint, build, or typecheck).",
    );
    expect(classifierNote("PowerShell")).toBe(
      "This PowerShell call ran one of this repository's own verification runners (test, lint, build, or typecheck).",
    );
  });
});

describe("blankQuotedSpans", () => {
  test("blanks paired spans of either quote and keeps the delimiters", () => {
    expect(blankQuotedSpans(`echo "npm test" 'just ci' done`)).toBe(`echo "" '' done`);
  });

  test("a span never pairs across a newline, so the lone quote stays literal", () => {
    expect(blankQuotedSpans('echo "a\nb" c')).toBe('echo "a\nb" c');
  });

  test("an unpaired quote stays literal and later text is still scanned", () => {
    expect(blankQuotedSpans(`it's; just test`)).toBe(`it's; just test`);
    expect(isVerificationCommand(`echo it's; just test`)).toBe(true);
  });
});

describe("plainCheckType", () => {
  test.each([
    ["just test", "test"],
    ["just test-hooks", "test"],
    ["just ci", "test"],
    ["just validate --check mcp", "test"],
    ["just check", "test"],
    ["npm test", "test"],
    ["bun.exe test", "test"],
    ["pnpm run test", "test"],
    ["pytest -q", "test"],
    ["cargo test", "test"],
    ["go test ./...", "test"],
    ["make check", "test"],
    ["make test", "test"],
    ["bats tests/bats", "test"],
    ["cd servers && uv run --project . pytest -q", "test"],
    ["just lint", "lint"],
    ["just lint-css", "lint"],
    ["just fmt-check", "lint"],
    ["pnpm.cmd run lint", "lint"],
    ["cargo clippy", "lint"],
    ["go vet ./...", "lint"],
    ["make lint", "lint"],
    ["ruff check servers/", "lint"],
    ["shellcheck scripts/x.sh", "lint"],
    ["just typecheck", "build"],
    ["just build", "build"],
    ["yarn run build", "build"],
    ["cargo build", "build"],
    ["cargo check", "build"],
    ["go build ./...", "build"],
    ["tsc.cmd --noEmit", "build"],
    ["just lint && just test", "test"],
    ["just test && just lint", "lint"],
    ["cd web && bun test > out.log 2>&1", "test"],
    ["bun test &> out.log", "test"],
    ["(bun test)", "test"],
    ['bun test -t "a | b; c"', "test"],
  ] as const)("%p is a plain %p run", (command, type) => {
    expect(plainCheckType(command)).toBe(type);
  });

  test.each([
    ["a pipe", "bun test ./fail.spec.ts 2>&1 | tail -1"],
    ["a background job", "bun test ./a.spec.ts > out.log 2>&1 &"],
    ["a list", 'bun test ./a.spec.ts >/dev/null 2>&1; echo "exit=$?"'],
    ["an or-list", "bun test || true"],
    ["a heredoc in a commit message", `git commit -m "$(cat <<'EOF'\nfix: green again, checked with cd web && bun test\nEOF\n)"`],
    ["a multi-line command", "cd web\nbun test"],
    ["a command substitution", "echo $(bun test)"],
    ["backticks", "echo `bun test`"],
    ["a runner before the last && segment", "bun test && echo done"],
    ["a quoted mention", 'echo "npm test"'],
    ["a version check", "bun test --version"],
    ["a help check", "pytest -h"],
    ["a collection that runs nothing", "pytest --collect-only"],
    ["a build of the tests that runs nothing", "cargo test --no-run"],
    ["a listing", "go test --list ."],
    ["no runner", "ls"],
  ])("%s is no plain check", (_name, command) => {
    expect(plainCheckType(command)).toBeNull();
  });
});

describe("outputTail", () => {
  test("keeps the end of the output, where a runner prints its summary", () => {
    expect(outputTail(`${"x".repeat(10)}\n3 pass\n`, 7)).toBe("\n3 pass");
  });

  test("keeps short output whole, trimmed", () => {
    expect(outputTail("  12 pass\n", 2000)).toBe("12 pass");
  });

  test("counts characters, not UTF-16 units", () => {
    expect(outputTail("ab✓✓", 3)).toBe("b✓✓");
  });
});

describe("failureExitCode", () => {
  test("reads the exit code from the first line of a failed shell call", () => {
    expect(failureExitCode("Exit code 1\nbun test v1.4.2\nerror: 0 test files matching")).toBe(1);
    expect(failureExitCode("Exit code 137")).toBe(137);
  });

  test("is null when the shell never started or the error is not text", () => {
    expect([failureExitCode("spawn /bin/bash ENOENT"), failureExitCode("output\nExit code 1"), failureExitCode(undefined), failureExitCode({ error: "Exit code 1" })]).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });
});

describe("exitCodeOf", () => {
  test("reads exitCode, then exit_code", () => {
    expect(exitCodeOf({ exitCode: 1 })).toBe(1);
    expect(exitCodeOf({ exit_code: 2 })).toBe(2);
    expect(exitCodeOf({ exitCode: 0, exit_code: 3 })).toBe(0);
  });

  test("degrades any other shape to null", () => {
    expect([exitCodeOf("some text"), exitCodeOf(undefined), exitCodeOf([1]), exitCodeOf({ exitCode: "1" })]).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });
});

describe("quotableCommand", () => {
  test("a short one-line command stays whole, without its outer whitespace", () => {
    expect(quotableCommand("just test")).toBe("just test");
    expect(quotableCommand("  cd app && just test 2>&1\n")).toBe("cd app && just test 2>&1");
  });

  test("a command over several lines quotes the line that ran the check", () => {
    expect(quotableCommand("cd app &&\n  just test --seed 4\necho done")).toBe("just test --seed 4…");
  });

  test("a command with no such line of its own quotes its first line", () => {
    expect(quotableCommand("echo a; python3 - <<'PY'\nprint(1); just = 2\nPY")).toBe("echo a; python3 - <<'PY'…");
  });

  test("a line past the limit is cut at 200 characters", () => {
    expect(quotableCommand(`just test ${"x".repeat(500)}`)).toBe(`just test ${"x".repeat(190)}…`);
    expect(quotableCommand(`just test ${"x".repeat(190)}`)).toBe(`just test ${"x".repeat(190)}`);
  });
});
