import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { withSlowGit } from "../../tests/fixtures/slow-git.ts";
import { workingTreeStamp } from "../tree-stamp.ts";
import { dispatch, type Output } from "./registry.ts";
import { ledgerPath } from "./status-file.ts";
import { gitLimit } from "../tree-stamp.ts";

// A loaded machine can exceed the 3 s the product gives git before it goes without a stamp.
gitLimit.ms = 60_000;

const NOW = 1_786_000_000_000;
const NOW_S = NOW / 1000;
const INVALID_BLOCK: Output = {
  decision: "block",
  reason:
    "Verification evidence has invalid schema. Use the evidence_log MCP tool (NOT manual file writes). Required: " +
    "entries[] with type, command, exit_code, output_snippet, timestamp fields.",
};

const roots: string[] = [];
const zone = process.env.TZ;
const configDir = process.env.CLAUDE_CONFIG_DIR;
let config: string;

beforeAll(() => {
  process.env.TZ = "UTC";
});

afterAll(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

beforeEach(() => {
  config = mkdtempSync(join(tmpdir(), "omca-task-completed-config-"));
  roots.push(config);
  process.env.CLAUDE_CONFIG_DIR = config;
});

afterEach(() => {
  delete process.env.OMCA_DISABLED_HOOKS;
  if (configDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = configDir;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function project(): string {
  const root = mkdtempSync(join(tmpdir(), "omca-task-completed-"));
  roots.push(root);
  return root;
}

const SUBAGENT = "a54ee4c474f89151b";

const record = (root: string, sessionId: string, now = NOW, agentId = "") =>
  dispatch({ event: "PostToolUse", session_id: sessionId, agent_id: agentId, tool_name: "Bash", tool_input: { command: "just test" } }, root, now);

const recordBackground = (root: string, sessionId: string, agentId = "") =>
  dispatch(
    { event: "PostToolUse", session_id: sessionId, agent_id: agentId, tool_name: "Bash", tool_input: { command: "just test" }, tool_response: { backgroundTaskId: "b1" } },
    root,
    NOW,
  );

const complete = (root: string, sessionId: string, now = NOW, task: Record<string, unknown> = { task_description: "anything" }) =>
  dispatch({ event: "TaskCompleted", session_id: sessionId, ...task }, root, now);

function writeLedger(path: string, content: string, mtimeSeconds: number): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  utimesSync(path, mtimeSeconds, mtimeSeconds);
}

describe("a verification run never holds a task that is not final", () => {
  test("nothing recorded: allows", async () => {
    expect(await complete(project(), crypto.randomUUID())).toEqual({});
  });

  test("a finished run, logged by the recorder: allows", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await record(root, sessionId);
    expect(await complete(root, sessionId)).toEqual({});
  });

  test("a run still in the background, which nothing has logged: allows", async () => {
    const root = project();
    const sessionId = crypto.randomUUID();
    await recordBackground(root, sessionId);
    await recordBackground(root, sessionId, SUBAGENT);
    expect(await complete(root, sessionId)).toEqual({});
    expect(await complete(root, sessionId, NOW, { agent_id: SUBAGENT })).toEqual({});
  });

  test("an unsafe session id carries no state, allows, and says so on stderr", async () => {
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await complete(project(), "../escape")).toEqual({});
      expect(errors).toHaveBeenCalledWith('omca: ignoring hook session state for an unsafe session id "../escape"');
    } finally {
      errors.mockRestore();
    }
  });
});

describe("a run's final task", () => {
  const FINAL_BLOCK: Output = {
    decision: "block",
    reason:
      "Task #3 'Review the run' is the final task of run 'test-run', and no passing final verification names it. Review the run, then record the verdict: " +
      'evidence_log(evidence_type="final_verification", command="<what the review covered>", exit_code=0, output_snippet="<verdict, naming any task closed as blocked>", task_id="3"). ' +
      "If the review finds a gap, fix it and review again.",
  };

  const verdict = (list: string, fields: Record<string, unknown> = {}): Record<string, unknown> => ({
    type: "final_verification",
    command: "reviewer: the whole run",
    exit_code: 0,
    output_snippet: "COMPLETE",
    timestamp: "2026-10-02T12:00:00Z",
    task_id: "3",
    run: "test-run",
    task_list: list,
    ...fields,
  });

  function listed(listId: string = crypto.randomUUID()): { root: string; sessionId: string } {
    const dir = join(config, "tasks", listId);
    mkdirSync(dir, { recursive: true });
    const base = { description: "", blocks: [], metadata: { run: "test-run" } };
    writeFileSync(join(dir, "1.json"), JSON.stringify({ ...base, id: "1", subject: "Do the work", status: "completed", blockedBy: [] }));
    writeFileSync(join(dir, "3.json"), JSON.stringify({ ...base, id: "3", subject: "Review the run", status: "in_progress", blockedBy: ["1"], metadata: { run: "test-run", final: true } }));
    const root = project();
    mkdirSync(join(root, ".omca", "state", "mod"), { recursive: true });
    writeFileSync(join(root, ".omca", "state", "mod", `${listId}.json`), JSON.stringify({ written_at: NOW, task_list: listId }));
    return { root, sessionId: listId };
  }

  const closing = (root: string, sessionId: string, taskId = "3") => complete(root, sessionId, NOW, { task_id: taskId });

  function withEntries(root: string, ...entries: readonly Record<string, unknown>[]): void {
    writeLedger(ledgerPath(root), JSON.stringify({ entries }), NOW_S);
  }

  test("a later failure supersedes an earlier pass", async () => {
    const { root, sessionId } = listed();
    withEntries(root, verdict(sessionId), verdict(sessionId, { exit_code: 1 }));
    expect(await closing(root, sessionId)).toEqual(FINAL_BLOCK);
  });

  test("the final task cannot close without its evidence, and the reason names the exact call", async () => {
    const { root, sessionId } = listed();
    expect(await closing(root, sessionId)).toEqual(FINAL_BLOCK);
  });

  test("the final task closes with a passing final verification logged for its id", async () => {
    const { root, sessionId } = listed();
    withEntries(root, verdict(sessionId));
    expect(await closing(root, sessionId)).toEqual({});
  });

  describe("against the working tree its verdict covers", () => {
    const MESSAGE = "Task #3 completed. The current code could not be checked against the code that passed, because git did not finish reading the working tree.";
    const UNCHECKED: Output = { systemMessage: MESSAGE, hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: MESSAGE } };

    // The client drops a message from a TaskCompleted hook, so it has to come with the TaskUpdate result.
    const updated = (root: string, sessionId: string, taskId = "3", { status = "completed", success = true } = {}) =>
      dispatch({ event: "PostToolUse", session_id: sessionId, tool_name: "TaskUpdate", tool_input: { taskId, status }, tool_response: { success } }, root, NOW);

    async function verified(): Promise<{ root: string; sessionId: string }> {
      const listing = listed();
      expect(Bun.spawnSync(["git", "init", "-q", listing.root], { env: process.env }).exitCode).toBe(0);
      withEntries(listing.root, verdict(listing.sessionId, { tree: await workingTreeStamp(listing.root) }));
      return listing;
    }

    test("the same tree closes it and a changed one does not", async () => {
      const { root, sessionId } = await verified();
      expect(await closing(root, sessionId)).toEqual({});
      writeFileSync(join(root, "later.txt"), "edited after the review\n");
      expect(await closing(root, sessionId)).toEqual(FINAL_BLOCK);
    });

    test("changed code git fails on does not close it", async () => {
      const { root, sessionId } = await verified();
      expect(Bun.spawnSync(["git", "init", "-q", join(root, "nested")], { env: process.env }).exitCode).toBe(0);
      writeFileSync(join(root, "nested", "f"), "");
      expect(await closing(root, sessionId)).toEqual(FINAL_BLOCK);
    });

    test("a git too slow at completion closes it and says the code was not checked", async () => {
      const { root, sessionId } = await verified();
      expect(await withSlowGit(() => closing(root, sessionId))).toEqual({});
      expect(await updated(root, sessionId, "2")).toEqual({});
      expect(await updated(root, sessionId)).toEqual(UNCHECKED);
      expect(await updated(root, sessionId)).toEqual({});
    });

    test("a verdict git was too slow to stamp closes it and says the code was not checked", async () => {
      const { root, sessionId } = await verified();
      withEntries(root, verdict(sessionId, { tree_unfinished: true }));
      expect(await closing(root, sessionId)).toEqual({});
      expect(await updated(root, sessionId)).toEqual(UNCHECKED);
    });

    test("a completion that did not go through leaves no message for a later one git could check", async () => {
      const { root, sessionId } = await verified();
      await withSlowGit(() => closing(root, sessionId));
      expect(await closing(root, sessionId)).toEqual({});
      expect(await updated(root, sessionId)).toEqual({});
    });

    test.each([
      ["another hook refused", { success: false }],
      ["a different update follows", { status: "in_progress" }],
    ])("a completion that %s is not reported, then or later", async (_, outcome) => {
      const { root, sessionId } = await verified();
      await withSlowGit(() => closing(root, sessionId));
      expect(await updated(root, sessionId, "3", outcome)).toEqual({});
      expect(await updated(root, sessionId)).toEqual({});
    });

    test("two final tasks closed in one reply are each reported", async () => {
      const { root, sessionId } = await verified();
      const at = join(config, "tasks", sessionId);
      writeFileSync(join(at, "4.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(at, "3.json"), "utf8")), id: "4" }));
      withEntries(root, verdict(sessionId, { tree_unfinished: true }), verdict(sessionId, { task_id: "4", tree_unfinished: true }));
      await closing(root, sessionId);
      await closing(root, sessionId, "4");
      expect(await updated(root, sessionId)).toEqual(UNCHECKED);
      expect((await updated(root, sessionId, "4")).systemMessage).toStartWith("Task #4 completed.");
    });

    test("an older verdict with neither field closes it silently", async () => {
      const { root, sessionId } = await verified();
      withEntries(root, verdict(sessionId));
      expect(await closing(root, sessionId)).toEqual({});
    });

    test("a slow git does not let a failed verdict close it", async () => {
      const { root, sessionId } = await verified();
      withEntries(root, verdict(sessionId, { exit_code: 1, tree_unfinished: true }));
      expect(await closing(root, sessionId)).toEqual(FINAL_BLOCK);
    });
  });

  test("a final verification logged for another task id does not count", async () => {
    const { root, sessionId } = listed();
    withEntries(root, verdict(sessionId, { task_id: "2" }));
    expect(await closing(root, sessionId)).toEqual(FINAL_BLOCK);
  });

  test("a passing verdict for the same id on another list, or in another run, does not count", async () => {
    const { root, sessionId } = listed();
    withEntries(root, verdict(".omca/state/tasks"), verdict("omca-other-checkout-1a2b3c4d"), verdict(sessionId, { run: "earlier-run" }));
    expect(await closing(root, sessionId)).toEqual(FINAL_BLOCK);
  });

  test("a passing verdict logged without its run and list does not count", async () => {
    const { root, sessionId } = listed();
    const { run: _run, task_list: _list, ...unstamped } = verdict(sessionId);
    withEntries(root, unstamped);
    expect(await closing(root, sessionId)).toEqual(FINAL_BLOCK);
  });

  test("a final verification with no task id does not count", async () => {
    const { root, sessionId } = listed();
    const { task_id: _taskId, ...unscoped } = verdict(sessionId);
    withEntries(root, unscoped);
    expect(await closing(root, sessionId)).toEqual(FINAL_BLOCK);
  });

  test("a failing final verification for its id does not count", async () => {
    const { root, sessionId } = listed();
    withEntries(root, verdict(sessionId, { exit_code: 1 }));
    expect(await closing(root, sessionId)).toEqual(FINAL_BLOCK);
  });

  test("another evidence type naming its id does not count", async () => {
    const { root, sessionId } = listed();
    withEntries(root, verdict(sessionId, { type: "test" }));
    expect(await closing(root, sessionId)).toEqual(FINAL_BLOCK);
  });

  test("a task that is not final closes with no final verification", async () => {
    const { root, sessionId } = listed();
    expect(await closing(root, sessionId, "1")).toEqual({});
  });

  test("a task closed as blocked completes with no final verification when it is not final", async () => {
    const { root, sessionId } = listed();
    writeFileSync(
      join(config, "tasks", sessionId, "2.json"),
      JSON.stringify({ id: "2", subject: "Call the vendor", description: "", blocks: [], blockedBy: [], status: "pending", metadata: { run: "test-run", blocked: "the vendor API is down" } }),
    );
    expect(await closing(root, sessionId, "2")).toEqual({});
  });

  test("a task id not on the list and a payload with an empty task id close", async () => {
    const { root, sessionId } = listed();
    expect(await closing(root, sessionId, "99")).toEqual({});
    expect(await closing(root, sessionId, "")).toEqual({});
  });

  test("the list is the one the mod's marker names", async () => {
    const { root } = listed("omca-shared");
    const sessionId = crypto.randomUUID();
    writeLedger(join(root, ".omca", "state", "mod", `${sessionId}.json`), JSON.stringify({ written_at: NOW, task_list: "omca-shared" }), NOW_S);
    expect(await closing(root, sessionId)).toEqual(FINAL_BLOCK);
  });

  test("a ledger the reader refuses blocks as invalid", async () => {
    const { root, sessionId } = listed();
    writeLedger(ledgerPath(root), "{not json", NOW_S);
    expect(await closing(root, sessionId)).toEqual(INVALID_BLOCK);
  });

  test("a ledger path that cannot be read blocks as invalid, never opens the gate", async () => {
    const { root, sessionId } = listed();
    mkdirSync(ledgerPath(root), { recursive: true });
    expect(await closing(root, sessionId)).toEqual(INVALID_BLOCK);
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a ledger with no read permission blocks as invalid", async () => {
    const { root, sessionId } = listed();
    withEntries(root, verdict(sessionId));
    chmodSync(ledgerPath(root), 0o000);
    expect(await closing(root, sessionId)).toEqual(INVALID_BLOCK);
  });

  test("with no marker, the final task on the session's own list still blocks", async () => {
    const listId = process.env.CLAUDE_CODE_TASK_LIST_ID;
    delete process.env.CLAUDE_CODE_TASK_LIST_ID;
    try {
      const { sessionId } = listed();
      const root = project();
      expect(await closing(root, sessionId)).toEqual(FINAL_BLOCK);
    } finally {
      if (listId !== undefined) process.env.CLAUDE_CODE_TASK_LIST_ID = listId;
    }
  });

  test("a malformed entry beside the verdict does not hide it", async () => {
    const { root, sessionId } = listed();
    withEntries(root, { type: "test" }, verdict(sessionId));
    expect(await closing(root, sessionId)).toEqual({});
  });

  test("final-verification in OMCA_DISABLED_HOOKS lets the final task close", async () => {
    const { root, sessionId } = listed();
    process.env.OMCA_DISABLED_HOOKS = "final-verification";
    expect(await closing(root, sessionId)).toEqual({});
  });

  test("task-completed in OMCA_DISABLED_HOOKS turns off the final check too", async () => {
    const { root, sessionId } = listed();
    process.env.OMCA_DISABLED_HOOKS = "task-completed";
    expect(await closing(root, sessionId)).toEqual({});
  });

  test("a passing test run the recorder logged is no verdict", async () => {
    const { root, sessionId } = listed();
    await record(root, sessionId);
    expect(await closing(root, sessionId)).toEqual(FINAL_BLOCK);
  });

  test("a verdict logged before a background run still closes the final task", async () => {
    const { root, sessionId } = listed();
    withEntries(root, verdict(sessionId));
    await recordBackground(root, sessionId);
    expect(await closing(root, sessionId)).toEqual({});
  });
});

describe("a full hook payload", () => {
  test("a full payload with nothing recorded answers nothing", async () => {
    const fixture = { hook_event_name: "TaskCompleted", task_description: "Implement feature X", session_id: "fixture-sid-101" };
    expect(await dispatch({ ...fixture, event: fixture.hook_event_name }, project(), NOW)).toEqual({});
  });
});
