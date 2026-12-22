import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { withSlowGit } from "../../tests/fixtures/slow-git.ts";
import { dispatch } from "../hooks/registry.ts";
import { appendEvidence, COMMAND_MAX_CHARS, type EvidenceEntry, KEEP_ENTRIES, rotateLedger, SNIPPET_MAX_CHARS, tools, VERIFIED_BY_MAX_CHARS } from "./evidence.ts";
import { gitLimit } from "../tree-stamp.ts";

// A loaded machine can exceed the 3 s the product gives git before it goes without a stamp.
gitLimit.ms = 60_000;

const SERVER = join(import.meta.dir, "..", "omca.ts");
const MODULE = join(import.meta.dir, "evidence.ts");
const ISO_SECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

const roots: string[] = [];
const servers: Bun.Subprocess[] = [];
const { CLAUDE_CONFIG_DIR, CLAUDE_CODE_TASK_LIST_ID } = process.env;
const LIST = "omca-evidence-spec";

// A killed process keeps its working directory open on Windows until it has exited, so the directory is removed only after the exit.
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.kill("SIGKILL");
    await server.exited;
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  for (const [name, value] of Object.entries({ CLAUDE_CONFIG_DIR, CLAUDE_CODE_TASK_LIST_ID })) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

/** Puts a run's task on the list the session reads: `CLAUDE_CODE_TASK_LIST_ID` under a scratch config directory. */
function onList(id: string, metadata: Record<string, unknown>): void {
  const config = mkdtempSync(join(tmpdir(), "omca-evidence-config-"));
  roots.push(config);
  process.env.CLAUDE_CONFIG_DIR = config;
  process.env.CLAUDE_CODE_TASK_LIST_ID = LIST;
  mkdirSync(join(config, "tasks", LIST), { recursive: true });
  writeFileSync(join(config, "tasks", LIST, `${id}.json`), JSON.stringify({ id, subject: "Final verification", description: "", status: "pending", blocks: [], blockedBy: [], metadata }));
}

function project(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omca-evidence-")));
  roots.push(root);
  expect(Bun.spawnSync(["git", "init", "-q", root], { env: process.env }).exitCode).toBe(0);
  return root;
}

const tool = (name: string) => {
  const found = tools.find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`no tool ${name}`);
  return found;
};
const call = async (name: string, args: Record<string, unknown>) => tool(name).call(args);

const ledgerFile = (root: string) => join(root, ".omca", "evidence", "verification-evidence.json");
const archiveFile = (root: string, month: string) => join(root, ".omca", "evidence", `verification-evidence.${month}.json`);
const read = (path: string) => readFileSync(path, "utf8");
const json = (data: unknown) => `${JSON.stringify(data, null, 2)}\n`;
const entries = (root: string) => JSON.parse(read(ledgerFile(root))).entries;

const log = (root: string, extra: Record<string, unknown> = {}) =>
  call("evidence_log", {
    evidence_type: "test",
    command: "just test",
    exit_code: 0,
    output_snippet: "5 passed",
    working_directory: root,
    ...extra,
  });

const entry = (i: number) => ({
  type: "test" as const,
  command: `cmd-${i}`,
  exit_code: 0,
  output_snippet: "ok",
  timestamp: "2026-10-02T00:00:00Z",
});

describe("appendEvidence", () => {
  test("shared append is byte-equivalent to the legacy writer and preserves unknown ledger data", async () => {
    const legacy = project();
    const shared = project();
    const document = { note: "keep", entries: [{ type: "test" }, { custom: [1, 2, 3] }] };
    for (const root of [legacy, shared]) {
      mkdirSync(join(root, ".omca", "evidence"), { recursive: true });
      writeFileSync(ledgerFile(root), json(document));
    }
    await log(legacy, { command: "c".repeat(2500), output_snippet: "😀".repeat(2500), verified_by: "executor", task_id: "7" });
    const trusted = entries(legacy).at(-1) as EvidenceEntry;
    expect(await appendEvidence(shared, trusted)).toEqual({ total: 3, isAppended: true });
    expect(read(ledgerFile(shared))).toBe(read(ledgerFile(legacy)));
  });

  test("native record IDs deduplicate under the same append lock without changing existing bytes", async () => {
    const root = project();
    const trusted = { ...entry(1), record_id: "native-retry", origin: "attested", provenance: { adapter: "opencode" } };
    expect(await appendEvidence(root, trusted)).toEqual({ total: 1, isAppended: true });
    const before = read(ledgerFile(root));
    expect(await appendEvidence(root, { ...trusted, command: "retry must not replace the original" })).toEqual({ total: 1, isAppended: false });
    expect(read(ledgerFile(root))).toBe(before);
    await Promise.all(Array.from({ length: 10 }, () => appendEvidence(root, trusted)));
    expect(entries(root)).toHaveLength(1);
  });

  test("a ledger over its cap moves its oldest entries to the archive before the append", async () => {
    const root = project();
    const seeded = Array.from({ length: 1001 }, (_, i) => entry(i));
    mkdirSync(join(root, ".omca", "evidence"), { recursive: true });
    writeFileSync(ledgerFile(root), json({ version: 1, entries: seeded }));
    expect(await appendEvidence(root, entry(9999), undefined, undefined, new Date("2026-10-15T12:00:00Z"))).toEqual({ total: KEEP_ENTRIES + 1, isAppended: true });
    expect(entries(root)).toEqual([...seeded.slice(-KEEP_ENTRIES), entry(9999)]);
    expect(JSON.parse(read(archiveFile(root, "202610"))).entries).toEqual(seeded.slice(0, -KEEP_ENTRIES));
  });

  test("an archive the reader refuses skips the rotation and still appends", async () => {
    const root = project();
    mkdirSync(join(root, ".omca", "evidence"), { recursive: true });
    writeFileSync(ledgerFile(root), json({ version: 1, entries: Array.from({ length: 1001 }, (_, i) => entry(i)) }));
    writeFileSync(archiveFile(root, "202610"), "not json");
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await appendEvidence(root, entry(9999), undefined, undefined, new Date("2026-10-15T12:00:00Z"))).toEqual({ total: 1002, isAppended: true });
    } finally {
      errors.mockRestore();
    }
    expect(read(archiveFile(root, "202610"))).toBe("not json");
  });

  test("a held lock times out after the wait the caller sets", async () => {
    const root = project();
    mkdirSync(join(root, ".omca", "evidence"), { recursive: true });
    writeFileSync(`${ledgerFile(root)}.lock`, `${process.pid} ${Date.now()} held ${hostname()}`);
    await expect(appendEvidence(root, entry(1), undefined, 50)).rejects.toThrow("timed out after 50 ms");
  });

  test("beforeWrite runs under the lock before reading or replacing ledger bytes", async () => {
    const root = project();
    mkdirSync(join(root, ".omca", "evidence"), { recursive: true });
    writeFileSync(ledgerFile(root), "corrupt but untouched");
    let calls = 0;
    await expect(appendEvidence(root, entry(1), async () => {
      calls++;
      expect(existsSync(`${ledgerFile(root)}.lock`)).toBe(true);
      throw new Error("native scope changed");
    })).rejects.toThrow("native scope changed");
    expect(calls).toBe(1);
    expect(read(ledgerFile(root))).toBe("corrupt but untouched");
    expect(existsSync(`${ledgerFile(root)}.lock`)).toBe(false);
  });
});

function seedLedger(root: string, count: number, make = entry): object[] {
  const seeded = Array.from({ length: count }, (_, i) => make(i));
  mkdirSync(join(root, ".omca", "evidence"), { recursive: true });
  writeFileSync(ledgerFile(root), json({ entries: seeded }));
  return seeded;
}

function startServer(project: string, env: Record<string, string>) {
  const childEnv = { ...process.env, ...env };
  if (!("CLAUDE_CODE_SESSION_ID" in env)) delete childEnv.CLAUDE_CODE_SESSION_ID;
  const proc = Bun.spawn([process.execPath, SERVER], { cwd: project, env: childEnv, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  servers.push(proc);
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let id = 0;
  return async (name: string, args: Record<string, unknown>): Promise<string> => {
    proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } })}\n`);
    proc.stdin.flush();
    while (!buffer.includes("\n")) {
      const { value, done } = await reader.read();
      if (done) throw new Error("the server closed stdout");
      buffer += decoder.decode(value, { stream: true });
    }
    const line = buffer.slice(0, buffer.indexOf("\n"));
    buffer = buffer.slice(line.length + 1);
    return JSON.parse(line).result.content[0].text;
  };
}

// git's fixed hash for a tree with no files, which a fresh repository stamps as.
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

describe("evidence_log", () => {
  test("evidence_log creates file: one entry, exact text and ledger", async () => {
    const root = project();
    const before = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    expect(await log(root)).toBe("Evidence recorded: test (exit 0), 1 total entries");
    const after = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    const [{ timestamp }] = entries(root);
    expect(timestamp).toMatch(ISO_SECONDS);
    expect(timestamp >= before && timestamp <= after).toBe(true);
    expect(read(ledgerFile(root))).toBe(
      json({ version: 1, entries: [{ type: "test", command: "just test", exit_code: 0, output_snippet: "5 passed", timestamp, tree: EMPTY_TREE }] }),
    );
  });

  test("evidence_log appends entries in order", async () => {
    const root = project();
    await log(root, { evidence_type: "build", command: "just build", output_snippet: "build success" });
    expect(await log(root, { evidence_type: "lint", command: "just lint", exit_code: 2 })).toBe(
      "Evidence recorded: lint (exit 2), 2 total entries",
    );
    expect(entries(root).map((e: { type: string; exit_code: number }) => [e.type, e.exit_code])).toEqual([
      ["build", 0],
      ["lint", 2],
    ]);
  });

  test("evidence_log truncates snippet at 2,000 characters", async () => {
    const root = project();
    await log(root, { exit_code: 1, output_snippet: "x".repeat(5000) });
    await log(root, { output_snippet: "😀".repeat(3000) });
    const [ascii, astral] = entries(root);
    expect(ascii.output_snippet).toBe("x".repeat(SNIPPET_MAX_CHARS));
    expect(astral.output_snippet).toBe("😀".repeat(SNIPPET_MAX_CHARS));
  });

  test("evidence_log truncates command at 2,000 characters and verified_by at 200", async () => {
    const root = project();
    await log(root, { command: "c".repeat(5000), verified_by: "v".repeat(500) });
    await log(root, { command: "😀".repeat(3000), verified_by: "😀".repeat(300) });
    const [ascii, astral] = entries(root);
    expect([ascii.command, ascii.verified_by]).toEqual(["c".repeat(COMMAND_MAX_CHARS), "v".repeat(VERIFIED_BY_MAX_CHARS)]);
    expect([astral.command, astral.verified_by]).toEqual(["😀".repeat(COMMAND_MAX_CHARS), "😀".repeat(VERIFIED_BY_MAX_CHARS)]);
  });

  test("evidence_log keeps verified_by when given and omits it when empty", async () => {
    const root = project();
    await log(root, { verified_by: "executor" });
    await log(root, { verified_by: "" });
    const [given, empty] = entries(root);
    expect(given.verified_by).toBe("executor");
    expect(Object.keys(empty)).toEqual(["type", "command", "exit_code", "output_snippet", "timestamp", "tree"]);
  });

  test("evidence_log stamps the working tree itself and ignores a stamp in its arguments", async () => {
    const root = project();
    writeFileSync(join(root, "a.txt"), "one\n");
    await log(root, { tree: "supplied-by-the-model" });
    writeFileSync(join(root, "a.txt"), "two\n");
    await log(root);
    const [first, second] = entries(root);
    expect(first.tree).toMatch(/^[0-9a-f]{40}$/);
    expect(second.tree).toMatch(/^[0-9a-f]{40}$/);
    expect(second.tree).not.toBe(first.tree);
  });

  test("evidence_log stores the entry without a stamp when git is missing", async () => {
    const root = project();
    const { PATH, Path } = process.env;
    process.env.PATH = join(root, "no-such-dir");
    process.env.Path = process.env.PATH;
    try {
      expect(await log(root)).toBe("Evidence recorded: test (exit 0), 1 total entries");
    } finally {
      process.env.PATH = PATH;
      if (Path === undefined) delete process.env.Path;
      else process.env.Path = Path;
    }
    expect(Object.keys(entries(root)[0])).toEqual(["type", "command", "exit_code", "output_snippet", "timestamp"]);
  });

  test("evidence_log records that git was too slow to stamp the entry, and says so", async () => {
    const root = project();
    expect(await withSlowGit(() => log(root))).toBe(
      "Evidence recorded: test (exit 0), 1 total entries. Git did not finish reading the working tree, so the entry does not record which code it covers.",
    );
    const [stored] = entries(root);
    expect(Object.keys(stored)).toEqual(["type", "command", "exit_code", "output_snippet", "timestamp", "tree_unfinished"]);
    expect(stored.tree_unfinished).toBe(true);
  });

  test("a final verification stores task_id, then the task's run and list, after verified_by and before the tree stamp", async () => {
    const root = project();
    onList("7", { run: "docs", final: true });
    await log(root, { evidence_type: "final_verification", verified_by: "orchestrator", task_id: "7" });
    const [stored] = entries(root);
    expect(Object.keys(stored)).toEqual(["type", "command", "exit_code", "output_snippet", "timestamp", "verified_by", "task_id", "run", "task_list", "tree"]);
    expect([stored.task_id, stored.run, stored.task_list]).toEqual(["7", "docs", LIST]);
  });

  test("a final verification naming a task that is not a final task on the list is refused, and nothing is written", async () => {
    const root = project();
    onList("7", { run: "docs" });
    for (const taskId of ["7", "8"]) {
      await expect(log(root, { evidence_type: "final_verification", task_id: taskId })).rejects.toThrow(`task #${taskId} is not a final task on this session's task list`);
    }
    expect(existsSync(ledgerFile(root))).toBe(false);
  });

  describe("with a worktree named on the run's final task", () => {
    const close = (root: string) => dispatch({ event: "TaskCompleted", session_id: "worktree-run", task_id: "7" }, root, Date.now());

    function checkouts(): { root: string; worktree: string } {
      const root = project();
      const worktree = join(project(), "wt");
      for (const args of [["-c", "user.name=a", "-c", "user.email=a@b.invalid", "commit", "-q", "--allow-empty", "-m", "init"], ["worktree", "add", "-q", worktree, "-b", "side"]]) {
        expect(Bun.spawnSync(["git", ...args], { cwd: root, env: process.env }).exitCode).toBe(0);
      }
      return { root, worktree: realpathSync.native(worktree) };
    }

    test("the verdict covers the worktree: an edit there reopens it and one in the session's checkout does not", async () => {
      const { root, worktree } = checkouts();
      onList("7", { run: "docs", final: true, worktree });
      writeFileSync(join(worktree, "work.txt"), "done\n");
      await log(root, { evidence_type: "final_verification", task_id: "7" });
      expect(entries(root)[0].worktree).toBe(worktree);
      writeFileSync(join(root, "other.txt"), "unrelated\n");
      await log(root);
      expect(await close(root)).toEqual({});
      writeFileSync(join(worktree, "work.txt"), "edited after the verdict\n");
      expect(await close(root)).toMatchObject({ decision: "block", reason: expect.stringContaining("no passing final verification names it") });
    });

    test("a path git does not list for the repository is refused, and nothing is written", async () => {
      const { root } = checkouts();
      for (const worktree of [project(), join(root, "missing")]) {
        onList("7", { run: "docs", final: true, worktree });
        await expect(log(root, { evidence_type: "final_verification", task_id: "7" })).rejects.toThrow("git does not list it for this repository");
      }
      expect(existsSync(ledgerFile(root))).toBe(false);
    });

    test("a worktree removed after the verdict holds the task and says what to do", async () => {
      const { root, worktree } = checkouts();
      onList("7", { run: "docs", final: true, worktree });
      await log(root, { evidence_type: "final_verification", task_id: "7" });
      rmSync(worktree, { recursive: true });
      expect(await close(root)).toMatchObject({ decision: "block", reason: expect.stringContaining("set metadata.worktree of task #7 to null") });
    });

    test("the session's own checkout is no separate worktree", async () => {
      const { root } = checkouts();
      onList("7", { run: "docs", final: true, worktree: root });
      await log(root, { evidence_type: "final_verification", task_id: "7" });
      expect(entries(root)[0]).not.toHaveProperty("worktree");
      expect(await close(root)).toEqual({});
    });
  });

  test("another evidence type keeps its task_id and is not stamped", async () => {
    const root = project();
    onList("7", { run: "docs", final: true });
    await log(root, { task_id: "7" });
    expect(entries(root)[0]).not.toHaveProperty("task_list");
  });

  test("evidence_log without task_id, or with an empty one, omits the key", async () => {
    const root = project();
    await log(root);
    await log(root, { task_id: "" });
    expect(entries(root).map((e: object) => "task_id" in e)).toEqual([false, false]);
  });

  test("a final verification without a task_id is refused, and nothing is written", async () => {
    const root = project();
    onList("7", { run: "docs", final: true });
    for (const extra of [{}, { task_id: "" }]) {
      await expect(log(root, { evidence_type: "final_verification", ...extra })).rejects.toThrow("a final_verification names the run's final task in task_id");
    }
    expect(existsSync(ledgerFile(root))).toBe(false);
  });

  test("evidence_log refuses a task_id that is not a string", async () => {
    const root = project();
    await expect(log(root, { evidence_type: "final_verification", task_id: 7 })).rejects.toThrow("task_id");
    expect(existsSync(ledgerFile(root))).toBe(false);
  });

  test("evidence_log caps a long task_id at 200 characters", async () => {
    const root = project();
    await log(root, { task_id: "9".repeat(500) });
    expect(entries(root)[0].task_id).toBe("9".repeat(200));
  });

  test("the evidence_log schema names task_id for final_verification", () => {
    const { properties } = tool("evidence_log").inputSchema;
    expect(properties.task_id).toEqual({ type: "string", default: "", description: "The id of the run's final task this verdict covers. Set it on final_verification entries only." });
    expect(properties).not.toHaveProperty("plan_sha256");
    expect(tool("evidence_log").inputSchema.required).toEqual(["evidence_type", "command", "exit_code", "output_snippet"]);
  });

  test("evidence_log leaves only the ledger in .omca/evidence", async () => {
    const root = project();
    await log(root);
    expect(readdirSync(join(root, ".omca", "evidence")).sort()).toEqual(["verification-evidence.json"]);
  });

  test("evidence_log resolves a subdirectory to the git root", async () => {
    const root = project();
    mkdirSync(join(root, "pkg", "src"), { recursive: true });
    await log(join(root, "pkg", "src"));
    expect(entries(root)).toHaveLength(1);
    expect(existsSync(join(root, "pkg", "src", ".omca"))).toBe(false);
  });

  test("evidence_log refuses a ledger that does not parse and leaves it untouched", async () => {
    const root = project();
    mkdirSync(join(root, ".omca", "evidence"), { recursive: true });
    writeFileSync(ledgerFile(root), "{corrupt");
    await expect(log(root)).rejects.toThrow(
      `${ledgerFile(root)} is not an evidence ledger ({"entries": [...]}); move it aside to keep logging evidence`,
    );
    expect(read(ledgerFile(root))).toBe("{corrupt");
  });

  test.each([
    ["version 2", '{"version":2,"entries":[]}'],
    ["a string version", '{"version":"1","entries":[]}'],
    ["a null version", '{"version":null,"entries":[]}'],
  ])("evidence_log refuses a ledger holding %s, naming the file, and leaves it untouched", async (_label, text) => {
    const root = project();
    mkdirSync(join(root, ".omca", "evidence"), { recursive: true });
    writeFileSync(ledgerFile(root), text);
    await expect(log(root)).rejects.toThrow(`${ledgerFile(root)}: its "version" is`);
    expect(read(ledgerFile(root))).toBe(text);
  });

  test("evidence_log stamps version 1 on a ledger that has none, and reads one that holds version 1", async () => {
    const root = project();
    mkdirSync(join(root, ".omca", "evidence"), { recursive: true });
    writeFileSync(ledgerFile(root), "{}");
    await log(root);
    expect(Object.keys(JSON.parse(read(ledgerFile(root))))).toEqual(["version", "entries"]);
    expect(await log(root)).toBe("Evidence recorded: test (exit 0), 2 total entries");
  });

  test("evidence_log keeps a malformed entry beside the one it appends", async () => {
    const root = project();
    mkdirSync(join(root, ".omca", "evidence"), { recursive: true });
    writeFileSync(ledgerFile(root), json({ entries: [{ type: "test" }] }));
    await log(root);
    expect(entries(root)).toHaveLength(2);
    expect(entries(root)[0]).toEqual({ type: "test" });
  });

  test("evidence_log keeps other top-level ledger keys", async () => {
    const root = project();
    mkdirSync(join(root, ".omca", "evidence"), { recursive: true });
    writeFileSync(ledgerFile(root), json({ note: "kept", entries: [] }));
    await log(root);
    expect(Object.keys(JSON.parse(read(ledgerFile(root))))).toEqual(["version", "note", "entries"]);
  });

  test("evidence_log rejects arguments that break the schema", async () => {
    const root = project();
    await expect(log(root, { evidence_type: "deploy" })).rejects.toThrow(
      "evidence_log: evidence_type must be one of build, test, lint, manual, final_verification",
    );
    await expect(log(root, { exit_code: 1.5 })).rejects.toThrow("evidence_log: exit_code must be an integer");
    await expect(log(root, { exit_code: "0" })).rejects.toThrow("evidence_log: exit_code must be an integer");
    await expect(log(root, { command: undefined })).rejects.toThrow("evidence_log: command must be a string");
    await expect(log(root, { verified_by: null })).rejects.toThrow("evidence_log: verified_by must be a string");
    expect(existsSync(ledgerFile(root))).toBe(false);
  });

  test("evidence_log parallel writers lose no entries", async () => {
    const root = project();
    const n = 30;
    await Promise.all(Array.from({ length: n }, (_, i) => log(root, { command: `cmd-${i}` })));
    const commands = entries(root).map((e: { command: string }) => e.command);
    expect(commands.sort()).toEqual(Array.from({ length: n }, (_, i) => `cmd-${i}`).sort());
  });

  test("evidence_log from 8 concurrent processes loses no entry", async () => {
    const root = project();
    const perProcess = 20;
    const script = [
      `const { tools } = await import(${JSON.stringify(MODULE)});`,
      `const { limits } = await import(${JSON.stringify(join(import.meta.dir, "..", "io.ts"))});`,
      `limits.lockMs = 120_000;`,
      `const log = tools.find((t) => t.name === "evidence_log");`,
      `for (let i = 0; i < ${perProcess}; i++) {`,
      `  await log.call({ evidence_type: "test", command: process.env.WORKER + "-" + i, exit_code: 0, output_snippet: "ok", working_directory: process.env.ROOT });`,
      `}`,
    ].join("\n");
    const workers = Array.from({ length: 8 }, (_, w) =>
      Bun.spawn([process.execPath, "-e", script], { env: { ...process.env, WORKER: `w${w}`, ROOT: root }, stderr: "pipe" }),
    );
    expect(await Promise.all(workers.map((worker) => worker.exited))).toEqual(Array(8).fill(0));
    const expected = workers.flatMap((_, w) => Array.from({ length: perProcess }, (_, i) => `w${w}-${i}`));
    expect(entries(root).map((e: { command: string }) => e.command).sort()).toEqual(expected.sort());
    expect(readdirSync(join(root, ".omca", "evidence"))).toEqual(["verification-evidence.json"]);
  });
});

describe("evidence_read", () => {
  test("evidence_read returns entries as the exact JSON text", async () => {
    const root = project();
    await log(root, { command: "just test", output_snippet: "all good" });
    expect(await call("evidence_read", { working_directory: root })).toBe(JSON.stringify({ entries: entries(root) }, null, 2));
  });

  test("evidence_read returns the newest 20 entries by default under a header, and limit 0 returns every entry", async () => {
    const root = project();
    const seeded = seedLedger(root, 30);
    const cut = await call("evidence_read", { working_directory: root });
    expect(cut).toStartWith("[showing 20 of 30 entries: pass limit=0 for all]\n");
    expect(cut).toBe(`[showing 20 of 30 entries: pass limit=0 for all]\n${JSON.stringify({ entries: seeded.slice(10) }, null, 2)}`);
    expect(await call("evidence_read", { working_directory: root, limit: 0 })).toBe(JSON.stringify({ entries: seeded }, null, 2));
  });

  test("evidence_read honors an explicit limit and adds no header when everything fits", async () => {
    const root = project();
    const seeded = seedLedger(root, 30);
    expect(await call("evidence_read", { working_directory: root, limit: 2 })).toBe(
      `[showing 2 of 30 entries: pass limit=0 for all]\n${JSON.stringify({ entries: seeded.slice(-2) }, null, 2)}`,
    );
    expect(await call("evidence_read", { working_directory: root, limit: 30 })).toBe(JSON.stringify({ entries: seeded }, null, 2));
  });

  test("evidence_read handles missing file", async () => {
    expect(await call("evidence_read", { working_directory: project() })).toBe("No verification evidence recorded.");
  });

  test("evidence_read treats an empty ledger as no evidence", async () => {
    const root = project();
    mkdirSync(join(root, ".omca", "evidence"), { recursive: true });
    for (const text of ["{}", json({ entries: [] })]) {
      writeFileSync(ledgerFile(root), text);
      expect(await call("evidence_read", { working_directory: root })).toBe("No verification evidence recorded.");
    }
  });

  test("evidence_read refuses a ledger of another version", async () => {
    const root = project();
    mkdirSync(join(root, ".omca", "evidence"), { recursive: true });
    writeFileSync(ledgerFile(root), '{"version":2,"entries":[]}');
    await expect(call("evidence_read", { working_directory: root })).rejects.toThrow(`${ledgerFile(root)}: its "version" is 2`);
  });

  test("evidence_read refuses a corrupt ledger with the same message evidence_log gives", async () => {
    const root = project();
    mkdirSync(join(root, ".omca", "evidence"), { recursive: true });
    for (const text of ["{corrupt", "[]", "null"]) {
      writeFileSync(ledgerFile(root), text);
      await expect(call("evidence_read", { working_directory: root })).rejects.toThrow(
        `${ledgerFile(root)} is not an evidence ledger ({"entries": [...]}); move it aside to keep logging evidence`,
      );
    }
  });
});

describe("ledger rotation", () => {
  const OCTOBER = new Date("2026-10-15T12:00:00Z");

  test("a 1,200-entry ledger keeps the newest 500 live and moves 700 to the month archive", async () => {
    const root = project();
    const seeded = seedLedger(root, 1200);
    expect(await rotateLedger(root, OCTOBER)).toBe(700);
    expect(read(ledgerFile(root))).toBe(json({ version: 1, entries: seeded.slice(700) }));
    expect(read(archiveFile(root, "202610"))).toBe(json({ version: 1, entries: seeded.slice(0, 700) }));
    expect(readdirSync(join(root, ".omca", "evidence")).sort()).toEqual([
      "verification-evidence.202610.json",
      "verification-evidence.json",
    ]);
  });

  test("rotation appends to the month's existing archive", async () => {
    const root = project();
    const seeded = seedLedger(root, 1001);
    const earlier = [entry(-2), entry(-1)];
    writeFileSync(archiveFile(root, "202610"), json({ entries: earlier }));
    expect(await rotateLedger(root, OCTOBER)).toBe(501);
    expect(read(archiveFile(root, "202610"))).toBe(json({ version: 1, entries: [...earlier, ...seeded.slice(0, 501)] }));
    expect(entries(root)).toHaveLength(KEEP_ENTRIES);
  });

  test("a ledger over 1 MiB rotates even under 1,000 entries", async () => {
    const root = project();
    const seeded = seedLedger(root, 600, (i) => ({ ...entry(i), output_snippet: "y".repeat(2000) }));
    expect(readFileSync(ledgerFile(root)).byteLength).toBeGreaterThan(1024 * 1024);
    expect(await rotateLedger(root, OCTOBER)).toBe(100);
    expect(read(ledgerFile(root))).toBe(json({ version: 1, entries: seeded.slice(100) }));
  });

  test("a ledger at 1,000 entries and under 1 MiB is left byte-identical", async () => {
    const root = project();
    seedLedger(root, 1000);
    const before = read(ledgerFile(root));
    expect(await rotateLedger(root, OCTOBER)).toBe(0);
    expect(read(ledgerFile(root))).toBe(before);
    expect(existsSync(archiveFile(root, "202610"))).toBe(false);
  });

  test("a month archive that holds a version other than 1 is refused naming the archive, and neither file changes", async () => {
    const root = project();
    seedLedger(root, 1001);
    const before = read(ledgerFile(root));
    const archive = '{"version":2,"entries":[]}';
    writeFileSync(archiveFile(root, "202610"), archive);
    await expect(rotateLedger(root, OCTOBER)).rejects.toThrow(`${archiveFile(root, "202610")}: its "version" is 2`);
    expect(read(ledgerFile(root))).toBe(before);
    expect(read(archiveFile(root, "202610"))).toBe(archive);
  });

  test("a missing ledger rotates nothing and creates no ledger", async () => {
    const root = project();
    expect(await rotateLedger(root, OCTOBER)).toBe(0);
    expect(readdirSync(join(root, ".omca", "evidence"))).toEqual([]);
  });

  test("the archive month is taken in UTC", async () => {
    const root = project();
    seedLedger(root, 1001);
    expect(await rotateLedger(root, new Date("2026-10-31T23:30:00-05:00"))).toBe(501);
    expect(existsSync(archiveFile(root, "202611"))).toBe(true);
  });
});

describe("through the server", () => {
  const testEvidence = { evidence_type: "test", command: "just test", exit_code: 0, output_snippet: "ok" };

  test("evidence_log before any hook call writes no status file", async () => {
    const root = project();
    const callTool = startServer(root, {});
    expect(await callTool("evidence_log", testEvidence)).toBe("Evidence recorded: test (exit 0), 1 total entries");
    expect(existsSync(join(root, ".omca", "state", "session"))).toBe(false);
  });

  test("a background run counts as logged once the client reports this agent's evidence_log call, not when the ledger changes", async () => {
    const root = project();
    const callTool = startServer(root, {});
    const sessionId = crypto.randomUUID();
    const statusFile = join(root, ".omca", "state", "session", `${sessionId}.json`);
    const hook = { event: "PostToolUse", session_id: sessionId, agent_id: "", tool_name: "Bash", tool_input: JSON.stringify({ command: "just test" }), tool_response: JSON.stringify({ backgroundTaskId: "b1" }) };
    expect(await callTool("omca_hook", hook)).toContain("PostToolUse");
    const recorded = JSON.parse(read(statusFile));
    expect(recorded.verification).toEqual({ command: "just test", at: recorded.last_hook_at, exit_code: null, evidence_logged: false });

    expect(await callTool("evidence_log", testEvidence)).toBe("Evidence recorded: test (exit 0), 1 total entries");
    expect(JSON.parse(read(statusFile)).verification).toEqual(recorded.verification);

    const logged = {
      event: "PostToolUse",
      session_id: sessionId,
      agent_id: "",
      tool_name: "mcp__plugin_oh-my-claudeagent_omca__evidence_log",
      tool_input: JSON.stringify(testEvidence),
      tool_response: JSON.stringify([{ type: "text", text: "Evidence recorded: test (exit 0), 1 total entries" }]),
    };
    expect(await callTool("omca_hook", logged)).toBe("{}");
    expect(JSON.parse(read(statusFile)).verification).toEqual({ ...recorded.verification, evidence_logged: true });
  });
});
