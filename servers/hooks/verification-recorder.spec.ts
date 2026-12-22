import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EVIDENCE_LOG_TOOL } from "../../src/core/verification.ts";
import { dispatch, type Payload } from "./registry.ts";
import { touchSession } from "./session-state.ts";
import { ledgerPath, statusPath } from "./status-file.ts";

const NOW = 1_786_000_000_000;
const NOW_S = NOW / 1000;
const NOTE = {
  hookSpecificOutput: {
    hookEventName: "PostToolUse",
    classifierContext:
      "This Bash call ran one of this repository's own verification runners (test, lint, build, or typecheck).",
  },
};

const roots: string[] = [];
const { CLAUDE_CONFIG_DIR: configDir, CLAUDE_CODE_TASK_LIST_ID: listId } = process.env;

afterEach(() => {
  delete process.env.OMCA_DISABLED_HOOKS;
  if (configDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = configDir;
  if (listId === undefined) delete process.env.CLAUDE_CODE_TASK_LIST_ID;
  else process.env.CLAUDE_CODE_TASK_LIST_ID = listId;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function project(): string {
  const root = mkdtempSync(join(tmpdir(), "omca-recorder-"));
  roots.push(root);
  return root;
}

/** Gives the session an open run it took on. */
function openRun(sessionId: string): void {
  process.env.CLAUDE_CONFIG_DIR = project();
  process.env.CLAUDE_CODE_TASK_LIST_ID = sessionId;
  const tasks = join(process.env.CLAUDE_CONFIG_DIR, "tasks", sessionId);
  mkdirSync(tasks, { recursive: true });
  writeFileSync(join(tasks, "1.json"), JSON.stringify({ id: "1", subject: "Say hello", status: "pending", metadata: { run: "hello-run" } }));
  touchSession(sessionId).takenRuns = new Set(["hello-run"]);
}

const POWERSHELL_NOTE = {
  hookSpecificOutput: {
    hookEventName: "PostToolUse",
    classifierContext:
      "This PowerShell call ran one of this repository's own verification runners (test, lint, build, or typecheck).",
  },
};

const bash = (sessionId: string, fields: Record<string, unknown>): Payload => ({
  event: "PostToolUse",
  session_id: sessionId,
  tool_name: "Bash",
  ...fields,
});

const record = (root: string, sessionId: string, command: string, now = NOW, agentId = "") =>
  dispatch(bash(sessionId, { tool_input: { command }, agent_id: agentId }), root, now);

const logEvidence = (root: string, sessionId: string, now = NOW, agentId = "", event = "PostToolUse") =>
  dispatch(
    {
      event,
      session_id: sessionId,
      agent_id: agentId,
      tool_name: EVIDENCE_LOG_TOOL,
      tool_input: { evidence_type: "test", command: "just test", exit_code: 0, output_snippet: "10 passed" },
      ...(event === "PostToolUse" ? { tool_response: [{ type: "text", text: "Evidence recorded: test (exit 0), 1 total entries" }] } : { error: "evidence_log: the ledger could not be read" }),
    },
    root,
    now,
  );

const failed = (sessionId: string, command: string, error: string, agentId = ""): Payload => ({
  event: "PostToolUseFailure",
  session_id: sessionId,
  agent_id: agentId,
  tool_name: "Bash",
  tool_input: { command },
  error,
});

const background = (root: string, sessionId: string, agentId = "") =>
  dispatch(bash(sessionId, { tool_input: { command: "just test" }, tool_response: { backgroundTaskId: "b1" }, agent_id: agentId }), root, NOW);

const slotOf = (sessionId: string, agentId: string) => touchSession(sessionId).verifications?.get(agentId);

const slot = (root: string, sessionId: string): unknown =>
  JSON.parse(readFileSync(statusPath(root, sessionId), "utf8")).verification;

const entries = (root: string): Record<string, unknown>[] =>
  existsSync(ledgerPath(root)) ? JSON.parse(readFileSync(ledgerPath(root), "utf8")).entries : [];

const nothingRecorded = (root: string, sessionId: string) => {
  expect(slot(root, sessionId)).toBeNull();
  expect(touchSession(sessionId).verifications?.get("")).toBeUndefined();
  expect(entries(root)).toEqual([]);
};

describe("recognised runners", () => {
  test("recorder: bare 'just test' records a slot", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    expect(await record(root, sessionId, "just test")).toEqual(NOTE);
    expect(JSON.parse(readFileSync(statusPath(root, sessionId), "utf8"))).toEqual({
      session_id: sessionId,
      last_hook_at: NOW_S,
      runs: [],
      verification: { command: "just test", at: NOW_S, exit_code: 0, evidence_logged: true },
    });
    expect(touchSession(sessionId).verifications?.get("")).toEqual({ command: "just test", at: NOW_S, exit_code: 0, evidence_logged: true });
  });

  test("recorder: a runner after && is anchored and records", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await record(root, sessionId, "cd servers && uv run --project . pytest -q");
    expect(slot(root, sessionId)).toMatchObject({ command: "cd servers && uv run --project . pytest -q" });
  });

  test("recorder: each ecosystem runner in the list records", async () => {
    const root = project();
    const commands = ["just ci", "npm test", "pnpm run lint", "cargo clippy", "go vet ./...", "make check", "bats tests/bats", "tsc --noEmit", "ruff check servers/", "shellcheck scripts/x.sh"];
    const recorded = [];
    for (const command of commands) {
      const sessionId = crypto.randomUUID();
      await record(root, sessionId, command);
      recorded.push((slot(root, sessionId) as { command: string } | null)?.command);
    }
    expect(recorded).toEqual(commands);
  });

  test("recorder: a hyphenated test or lint recipe records", async () => {
    const root = project();
    const commands = ["just test-hooks", "just test-unit", "just test-e2e", "just test-mcp", "just test-all", "just lint-css", "just lint-docs", "just typecheck"];
    const recorded = [];
    for (const command of commands) {
      const sessionId = crypto.randomUUID();
      await record(root, sessionId, command);
      recorded.push((slot(root, sessionId) as { command: string } | null)?.command);
    }
    expect(recorded).toEqual(commands);
  });

  test("recorder: a suffix on a non-check recipe records nothing", async () => {
    const root = project();
    for (const command of ["just fmt", "just build-and-deploy", "just release 2.19.0", "just install-hooks"]) {
      const sessionId = crypto.randomUUID();
      expect(await record(root, sessionId, command)).toEqual({});
      nothingRecorded(root, sessionId);
    }
  });
});

describe("PowerShell and Windows runner names", () => {
  test("recorder: a PowerShell verification records a slot and answers a PowerShell note", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    const payload = { ...bash(sessionId, { tool_input: { command: "npm.cmd test" }, tool_response: { exitCode: 1 } }), tool_name: "PowerShell" };
    expect(await dispatch(payload, root, NOW)).toEqual(POWERSHELL_NOTE);
    expect(JSON.parse(readFileSync(statusPath(root, sessionId), "utf8"))).toEqual({
      session_id: sessionId,
      last_hook_at: NOW_S,
      runs: [],
      verification: { command: "npm.cmd test", at: NOW_S, exit_code: 1, evidence_logged: true },
    });
    expect(touchSession(sessionId).verifications?.get("")).toEqual({ command: "npm.cmd test", at: NOW_S, exit_code: 1, evidence_logged: true });
  });

  test("recorder: a PowerShell call that is not a verification records nothing", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    const payload = (command: string) => ({ ...bash(sessionId, { tool_input: { command } }), tool_name: "PowerShell" });
    for (const command of ["Get-ChildItem", "Write-Host 'bun.exe test'", 'Write-Host "npm.cmd test"', "git commit -m 'run just test'"]) {
      expect(await dispatch(payload(command), root, NOW)).toEqual({});
    }
    nothingRecorded(root, sessionId);
  });

  test("recorder: the .cmd and .exe runner names record under Bash too", async () => {
    const root = project();
    for (const command of ["bun.exe test", "npm.cmd test", "tsc.cmd --noEmit", "just.exe ci"]) {
      const sessionId = crypto.randomUUID();
      expect(await record(root, sessionId, command)).toEqual(NOTE);
      expect(slot(root, sessionId)).toMatchObject({ command });
    }
  });

  test("recorder: a tool whose name only starts like a shell records nothing", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    for (const tool_name of ["PowerShellX", "Bash2", "powershell", "bash"]) {
      const payload = { ...bash(sessionId, { tool_input: { command: "just test" } }), tool_name };
      expect(await dispatch(payload, root, NOW)).toEqual({});
    }
    nothingRecorded(root, sessionId);
  });

  test("recorder: OMCA_DISABLED_HOOKS listing this hook silences a PowerShell call too", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    process.env.OMCA_DISABLED_HOOKS = "verification-recorder";
    const payload = { ...bash(sessionId, { tool_input: { command: "just test" } }), tool_name: "PowerShell" };
    expect(await dispatch(payload, root, NOW)).toEqual({});
    nothingRecorded(root, sessionId);
  });
});

describe("mentions are not invocations", () => {
  test("recorder: a runner inside a double-quoted span records nothing", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    expect(await record(root, sessionId, 'echo "npm test"')).toEqual({});
    nothingRecorded(root, sessionId);
  });

  test("recorder: a runner inside a single-quoted span records nothing", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    expect(await record(root, sessionId, "printf '%s' 'just test'")).toEqual({});
    nothingRecorded(root, sessionId);
  });

  test("recorder: a commit message naming a runner records nothing", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    expect(await record(root, sessionId, 'git commit -m "fix the npm test flake"')).toEqual({});
    nothingRecorded(root, sessionId);
  });

  test("recorder: a runner chained after a commit message records", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    expect(await record(root, sessionId, 'git commit -m "fix the npm test flake" && npm test')).toEqual(NOTE);
    expect(slot(root, sessionId)).toMatchObject({ command: 'git commit -m "fix the npm test flake" && npm test' });
  });

  test("recorder: an unrecognised command records nothing", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    expect(await record(root, sessionId, "ls -la")).toEqual({});
    nothingRecorded(root, sessionId);
  });

  test("recorder: a mid-command flag value is not an invocation", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    expect(await record(root, sessionId, "grep --include=pytest -r x .")).toEqual({});
    nothingRecorded(root, sessionId);
  });

  test("recorder: a tool other than Bash records nothing", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    const payload = { ...bash(sessionId, { tool_input: { command: "just test" } }), tool_name: "Monitor" };
    expect(await dispatch(payload, root, NOW)).toEqual({});
    nothingRecorded(root, sessionId);
  });
});

describe("single-slot overwrite policy", () => {
  test("recorder: a later verification replaces the slot", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await record(root, sessionId, "just test");
    expect(await record(root, sessionId, "just lint", NOW + 10_000)).toEqual(NOTE);
    expect(slot(root, sessionId)).toEqual({ command: "just lint", at: NOW_S + 10, exit_code: 0, evidence_logged: true });
  });

  test("recorder: a run still in the background is replaced by a later run, and only the finished run is logged", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await dispatch(bash(sessionId, { tool_input: { command: "just test" }, tool_response: { backgroundTaskId: "b1" } }), root, NOW);
    expect(slot(root, sessionId)).toEqual({ command: "just test", at: NOW_S, exit_code: null, evidence_logged: false });
    await record(root, sessionId, "just lint", NOW + 10_000);
    expect(slot(root, sessionId)).toEqual({ command: "just lint", at: NOW_S + 10, exit_code: 0, evidence_logged: true });
    expect(entries(root).map(({ command }) => command)).toEqual(["just lint"]);
  });

  test("recorder: a verification in another session leaves this session's slot alone", async () => {
    const root = project();
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    await record(root, first, "just test");
    await record(root, second, "just lint");
    expect([slot(root, first), slot(root, second)]).toEqual([
      { command: "just test", at: NOW_S, exit_code: 0, evidence_logged: true },
      { command: "just lint", at: NOW_S, exit_code: 0, evidence_logged: true },
    ]);
  });
});

describe("each finished run is logged in the evidence ledger", () => {
  test("a passing run logs its type, command, exit code, output tail, time and the main conversation", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    const tool_response = { stdout: `${"x".repeat(3000)}\n12 pass\n0 fail\n`, stderr: "", interrupted: false };
    await dispatch(bash(sessionId, { tool_input: { command: "bun test ./servers" }, tool_response }), root, NOW);
    const [entry] = entries(root);
    expect(entry).toEqual({
      type: "test",
      command: "bun test ./servers",
      exit_code: 0,
      output_snippet: `${"x".repeat(2000 - "\n12 pass\n0 fail".length)}\n12 pass\n0 fail`,
      timestamp: new Date(NOW).toISOString().replace(/\.\d{3}Z$/, "Z"),
      verified_by: "main",
    });
  });

  test("a failed run logs its exit code and the error text", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await dispatch(failed(sessionId, "just lint", "Exit code 2\nerror: 3 problems"), root, NOW);
    expect(entries(root)).toEqual([expect.objectContaining({ type: "lint", command: "just lint", exit_code: 2, output_snippet: "Exit code 2\nerror: 3 problems" })]);
  });

  test("a typecheck is logged as a build", async () => {
    const root = project();
    await record(root, crypto.randomUUID(), "just typecheck");
    expect(entries(root)).toEqual([expect.objectContaining({ type: "build", command: "just typecheck" })]);
  });

  test("a subagent's run carries its agent type, passing or failing", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await dispatch(bash(sessionId, { tool_input: { command: "just test" }, agent_id: "a54ee4c474f89151b", agent_type: "oh-my-claudeagent:executor" }), root, NOW);
    await dispatch({ ...failed(sessionId, "cargo test", "Exit code 101\nerror: test failed", "a54ee4c474f89151b"), agent_type: "oh-my-claudeagent:executor" }, root, NOW);
    expect(entries(root).map(({ verified_by, exit_code }) => [verified_by, exit_code])).toEqual([
      ["oh-my-claudeagent:executor", 0],
      ["oh-my-claudeagent:executor", 101],
    ]);
    expect(slotOf(sessionId, "a54ee4c474f89151b")).toMatchObject({ evidence_logged: true });
  });

  test("a run still in the background writes nothing", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    expect(await dispatch(bash(sessionId, { tool_input: { command: "just test", run_in_background: true }, tool_response: { backgroundTaskId: "b1" } }), root, NOW)).toEqual(NOTE);
    expect(entries(root)).toEqual([]);
    expect(slot(root, sessionId)).toMatchObject({ exit_code: null, evidence_logged: false });
  });

  test("an interrupted run writes nothing", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await dispatch(bash(sessionId, { tool_input: { command: "just test" }, tool_response: { stdout: "", stderr: "", interrupted: true } }), root, NOW);
    expect(entries(root)).toEqual([]);
    expect(slot(root, sessionId)).toMatchObject({ exit_code: null, evidence_logged: false });
  });

  test("a runner past the quoted 200 characters is still typed and logged", async () => {
    const root = project();
    await record(root, crypto.randomUUID(), `cd ${"x".repeat(250)} && just lint`);
    expect(entries(root)).toEqual([expect.objectContaining({ type: "lint", command: `cd ${"x".repeat(197)}…` })]);
  });

  test("a quoted mention of a runner writes nothing", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await record(root, sessionId, 'echo "npm test"');
    nothingRecorded(root, sessionId);
  });

  test("a ledger the reader refuses keeps its bytes, leaves the slot unlogged and still answers the note", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await record(root, sessionId, "just test");
    writeFileSync(ledgerPath(root), "not json");
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await record(root, sessionId, "just lint", NOW + 1_000)).toEqual(NOTE);
    } finally {
      errors.mockRestore();
    }
    expect(readFileSync(ledgerPath(root), "utf8")).toBe("not json");
    expect(slot(root, sessionId)).toMatchObject({ command: "just lint", evidence_logged: false });
  });
});

describe("only a plain check is logged, since only its exit code is the check's own", () => {
  const NOT_LOGGED = {
    hookSpecificOutput: {
      ...NOTE.hookSpecificOutput,
      additionalContext:
        "[OMCA] OMCA did not log this check: its exit code may not be the check's own, as in a pipe, a list, a background job, a heredoc or a command substitution, or the command ran no check. Run the check plainly, or log its real result with evidence_log.",
    },
  };

  test.each([
    ["a pipe into tail", "bun test ./fail.spec.ts 2>&1 | tail -1"],
    ["a background job that has not finished", "bun test ./a.spec.ts > out.log 2>&1 &"],
    ["a list that echoes the exit code", 'bun test ./a.spec.ts >/dev/null 2>&1; echo "exit=$?"'],
    ["a commit whose heredoc message names a runner", `git commit -m "$(cat <<'EOF'\nfix: green again, checked with cd web && bun test\nEOF\n)"`],
    ["a runner before the last && segment", "bun test && echo done"],
    ["a version check", "bun test --version"],
  ])("%s writes nothing, and tells the model why only while a run is open", async (_name, command) => {
    const root = project();
    const sessionId = crypto.randomUUID();
    expect(await record(root, sessionId, command)).toEqual(NOTE);
    openRun(sessionId);
    expect(await record(root, sessionId, command)).toEqual(NOT_LOGGED);
    expect(entries(root)).toEqual([]);
    expect(slot(root, sessionId)).toMatchObject({ evidence_logged: false });
  });

  test("a failed check in a pipe writes nothing", async () => {
    const root = project();
    await dispatch(failed(crypto.randomUUID(), "bun test | tee out.log", "Exit code 1\n1 fail"), root, NOW);
    expect(entries(root)).toEqual([]);
  });

  test("a plain check gets no note, and an && chain is typed by its last runner", async () => {
    const root = project();
    expect(await record(root, crypto.randomUUID(), "just lint && just test")).toEqual(NOTE);
    expect(await record(root, crypto.randomUUID(), "cd web && bun test > out.log 2>&1")).toEqual(NOTE);
    expect(entries(root).map(({ type, command }) => [type, command])).toEqual([
      ["test", "just lint && just test"],
      ["test", "cd web && bun test > out.log 2>&1"],
    ]);
  });

  test("a payload with no session still logs a plain check", async () => {
    const root = project();
    expect(await dispatch({ event: "PostToolUse", tool_name: "Bash", tool_input: { command: "just test" } }, root, NOW)).toEqual(NOTE);
    expect(entries(root)).toEqual([expect.objectContaining({ type: "test", command: "just test", verified_by: "main" })]);
  });

  test("secrets in the output are masked before they reach the ledger", async () => {
    const root = project();
    const stdout = "connecting to postgres://admin:hunter2pass@db.example.com/app\nTOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789AB\n3 pass\n";
    await dispatch(bash(crypto.randomUUID(), { tool_input: { command: "just test" }, tool_response: { stdout, stderr: "" } }), root, NOW);
    expect(entries(root)[0]?.output_snippet).toBe("connecting to postgres://admin:<masked>@db.example.com/app\nTOKEN=<masked>\n3 pass");
  });
});

describe("a verification belongs to the agent that ran it", () => {
  test("a subagent's verification is kept under its agent id and leaves the status file's slot empty", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    expect(await record(root, sessionId, "bun run build", NOW, "a54ee4c474f89151b")).toEqual(NOTE);
    expect(slotOf(sessionId, "a54ee4c474f89151b")).toEqual({ command: "bun run build", at: NOW_S, exit_code: 0, evidence_logged: true });
    expect(slotOf(sessionId, "")).toBeUndefined();
  });

  test("the main conversation's own evidence_log marks its background run logged in the session and the status file", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await background(root, sessionId);
    expect(await logEvidence(root, sessionId, NOW + 5_000)).toEqual({});
    expect(slotOf(sessionId, "")?.evidence_logged).toBe(true);
    expect(slot(root, sessionId)).toEqual({ command: "just test", at: NOW_S, exit_code: null, evidence_logged: true });
  });

  test("a subagent's evidence_log leaves the main conversation's slot unlogged", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await background(root, sessionId);
    await logEvidence(root, sessionId, NOW + 5_000, "a79f8f1889e2d7984");
    expect(slotOf(sessionId, "")?.evidence_logged).toBe(false);
    expect(slot(root, sessionId)).toMatchObject({ evidence_logged: false });
  });

  test("a subagent's evidence_log marks that subagent's own slot", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await background(root, sessionId, "a79f8f1889e2d7984");
    await logEvidence(root, sessionId, NOW + 5_000, "a79f8f1889e2d7984");
    expect(slotOf(sessionId, "a79f8f1889e2d7984")?.evidence_logged).toBe(true);
  });

  test("an evidence_log call the server refused marks nothing", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await background(root, sessionId);
    await logEvidence(root, sessionId, NOW + 5_000, "", "PostToolUseFailure");
    expect(slotOf(sessionId, "")?.evidence_logged).toBe(false);
  });

  test("an evidence_log with no recorded verification creates no slot", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await logEvidence(root, sessionId);
    expect(touchSession(sessionId).verifications).toBeUndefined();
  });

  test("a new verification drops other agents' slots older than an hour", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await record(root, sessionId, "just test", NOW, "early-agent");
    await record(root, sessionId, "just lint", NOW + 3_601_000);
    expect([...(touchSession(sessionId).verifications?.keys() ?? [])]).toEqual([""]);
  });
});

describe("a failed verification is recorded too", () => {
  test("a run that exited non-zero records its exit code and answers no note", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    const error = "Exit code 1\nbun test v1.4.2 (744846f84)\nerror: 0 test files matching **{.test,.spec}.{js,ts}";
    expect(await dispatch(failed(sessionId, "bun test", error), root, NOW)).toEqual({});
    expect(slot(root, sessionId)).toEqual({ command: "bun test", at: NOW_S, exit_code: 1, evidence_logged: true });
  });

  test("a failed run under a subagent is that subagent's", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await dispatch(failed(sessionId, "cargo test", "Exit code 101\nerror: test failed", "a54ee4c474f89151b"), root, NOW);
    expect(slotOf(sessionId, "a54ee4c474f89151b")).toEqual({ command: "cargo test", at: NOW_S, exit_code: 101, evidence_logged: true });
    expect(slotOf(sessionId, "")).toBeUndefined();
  });

  test("a failure with no exit code line means the command never ran and records nothing", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await dispatch(failed(sessionId, "just test", "spawn /bin/bash ENOENT"), root, NOW);
    expect(touchSession(sessionId).verifications).toBeUndefined();
  });

  test("a failed command that is not a verification records nothing", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await dispatch(failed(sessionId, "ls missing-dir", "Exit code 2\nls: cannot access 'missing-dir'"), root, NOW);
    expect(touchSession(sessionId).verifications).toBeUndefined();
  });
});

describe("exit_code is display-only", () => {
  test("recorder: exitCode is carried through when present", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await dispatch(bash(sessionId, { tool_input: { command: "just test" }, tool_response: { exitCode: 1 } }), root, NOW);
    expect(slot(root, sessionId)).toMatchObject({ exit_code: 1 });
  });

  test("recorder: a success with no exit code in its response records 0, since a non-zero exit fails the call", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    const output = await dispatch(bash(sessionId, { tool_input: { command: "just test" }, tool_response: "some text" }), root, NOW);
    expect(output).toEqual(NOTE);
    expect(slot(root, sessionId)).toMatchObject({ exit_code: 0 });
  });

  test("recorder: a verification sent to the background has no exit code yet", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await dispatch(bash(sessionId, { tool_input: { command: "just test", run_in_background: true }, tool_response: { backgroundTaskId: "b1" } }), root, NOW);
    expect(slot(root, sessionId)).toMatchObject({ exit_code: null });
  });
});

describe("a run whose output reports a failure the exit code hid", () => {
  const response = (hiddenRunFailure?: string) => ({ stdout: "0 pass\n1 fail\n", stderr: "", interrupted: false, ...(hiddenRunFailure === undefined ? {} : { hiddenRunFailure }) });

  test.each(["tests", "other"])("recorder: hiddenRunFailure %p records no exit code and tells the model the run did not pass", async (kind) => {
    const root = project();
    const sessionId = crypto.randomUUID();
    const output = await dispatch(bash(sessionId, { tool_input: { command: "bun test | tail -5" }, tool_response: response(kind) }), root, NOW);
    expect(output.hookSpecificOutput?.classifierContext).toBe(NOTE.hookSpecificOutput.classifierContext);
    expect(output.hookSpecificOutput?.additionalContext).toContain("so the run did not pass");
    expect(slot(root, sessionId)).toEqual({ command: "bun test | tail -5", at: NOW_S, exit_code: null, evidence_logged: false });
    expect(entries(root)).toEqual([]);
  });

  test("recorder: a piped run without the field shows exit 0 in the slot but logs nothing and says why", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    openRun(sessionId);
    const output = await dispatch(bash(sessionId, { tool_input: { command: "bun test | tail -5" }, tool_response: response() }), root, NOW);
    expect(output.hookSpecificOutput?.additionalContext).toStartWith("[OMCA] OMCA did not log this check");
    expect(slot(root, sessionId)).toMatchObject({ exit_code: 0, evidence_logged: false });
    expect(entries(root)).toEqual([]);
  });

  test("recorder: a non-zero exit keeps its exit code", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await dispatch(failed(sessionId, "bun test", "Exit code 1\n0 pass\n1 fail"), root, NOW);
    expect(slot(root, sessionId)).toMatchObject({ exit_code: 1 });
  });
});

describe("kill switch and malformed input", () => {
  test("recorder: OMCA_DISABLED_HOOKS listing this hook records nothing", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    process.env.OMCA_DISABLED_HOOKS = "verification-recorder";
    expect(await record(root, sessionId, "just test")).toEqual({});
    nothingRecorded(root, sessionId);
  });

  test("recorder: a payload with no command answers nothing and records nothing", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    expect(await dispatch(bash(sessionId, { tool_input: {} }), root, NOW)).toEqual({});
    nothingRecorded(root, sessionId);
  });

  test("recorder: a payload with no session id still answers the note and records nothing", async () => {
    const root = project();
    expect(await dispatch({ event: "PostToolUse", tool_name: "Bash", tool_input: { command: "just test" } }, root, NOW)).toEqual(NOTE);
  });
});

describe("classifier note", () => {
  test("classifier note: a recognised runner emits the note and still records a slot", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    expect(await record(root, sessionId, "just test")).toEqual(NOTE);
    expect(slot(root, sessionId)).toMatchObject({ command: "just test" });
  });

  test("classifier note: the note is a single short assertion within the platform cap", async () => {
    const output = await record(project(), crypto.randomUUID(), "just ci");
    const note = String(output.hookSpecificOutput?.classifierContext);
    // 2000 characters is the platform's per-call cap, shared by every hook answering the call.
    expect(note.length).toBeLessThan(2000);
    expect(note).not.toContain("\n");
  });
});

describe("a full hook payload", () => {
  test("a full payload records a slot with the exit code and answers the note", async () => {
    const root = project();
    const fixture = {
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
      tool_input: { command: "just test" },
      tool_response: { exitCode: 0 },
      session_id: "fixture-sid-001",
    };
    expect(await dispatch({ ...fixture, event: fixture.hook_event_name }, root, NOW)).toEqual(NOTE);
    expect(slot(root, "fixture-sid-001")).toEqual({ command: "just test", at: NOW_S, exit_code: 0, evidence_logged: true });
  });
});

test("hooks.json sends shell results, failures and evidence_log calls to the recorder, and registers nothing on PermissionRequest", () => {
  const hooks = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "hooks", "hooks.json"), "utf8")).hooks;
  const tools = hooks.PostToolUse.flatMap((group: { matcher: string }) => group.matcher.split("|"));
  expect(tools).toEqual(expect.arrayContaining(["Bash", "PowerShell", EVIDENCE_LOG_TOOL]));
  expect(hooks.PostToolUseFailure.map((group: { matcher?: string }) => group.matcher)).toEqual([undefined]);
  expect(hooks.PermissionRequest).toBeUndefined();
});
