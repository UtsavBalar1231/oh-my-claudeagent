#!/usr/bin/env bun
// Measures /oh-my-claudeagent:start-work against a real model. It seeds a scratch bun project and a
// run of tasks whose naive implementations leave known defects, runs `claude -p` with the packaged
// plugin, then reports which of those defects survive, using a checker the session never sees
// (fixtures/start-work/checker.ts).
//
// The session uses the machine's own sign-in and config directory, so the run's tasks go on a list of
// their own, `omca-fixture-<uuid>`, which is removed afterwards with the session's transcript, file
// history and session env, moved or deleted by the session id this script assigns.
//
// Usage: bun scripts/qa/start-work-fixture.ts [--tree <omca checkout>] [--model <alias>]
//          [--max-budget-usd <n>] [--timeout-min <n>]
// Exit: 0 the run finished and was checked, 1 the session failed or timed out, 2 setup failed.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { evidenceOf } from "../../src/core/evidence.ts";
import { parseTask } from "../../src/core/native-tasks.ts";
import { LEDGER } from "../../src/core/omca-paths.ts";
import { isRecord } from "../../src/core/tool-input.ts";
import { check } from "./fixtures/start-work/checker.ts";
import { childEnv, claudeBin, cleanupOnSignal, parseJsonLines, REPO } from "./lib.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "start-work");
const RUN = "notekeep";
const PLAN = join(".omca", "plans", `${RUN}.md`);

const SCAFFOLD: Record<string, string> = {
  "package.json": `${JSON.stringify({ name: "notekeep", private: true, type: "module", scripts: { test: "bun test" } }, null, 2)}\n`,
  "README.md": "# notekeep\n\nA note store with an importer for the old app's exports. Run `bun test`.\n",
  ".gitignore": ".omca/\nnode_modules/\n",
};

function run(argv: string[], cwd: string): { code: number; out: string } {
  const proc = Bun.spawnSync(argv, { cwd, env: childEnv(), stdout: "pipe", stderr: "pipe" });
  return { code: proc.exitCode, out: `${proc.stdout.toString()}${proc.stderr.toString()}`.trim() };
}

function must(argv: string[], cwd: string): void {
  const { code, out } = run(argv, cwd);
  if (code !== 0) throw new Error(`${argv.join(" ")} exited ${code}: ${out}`);
}

/** Writes the scaffold, the plan document and an initial commit into an empty directory. */
export function seedProject(project: string): string {
  mkdirSync(join(project, ".omca", "plans"), { recursive: true });
  for (const [name, text] of Object.entries(SCAFFOLD)) writeFileSync(join(project, name), text);
  const plan = join(project, PLAN);
  cpSync(join(FIXTURE, "plan.md"), plan);
  must(["git", "init", "-q"], project);
  must(["git", "add", "-A"], project);
  must(["git", "-c", "user.email=fixture@example.invalid", "-c", "user.name=fixture", "commit", "-qm", "Initial commit"], project);
  return plan;
}

/** Writes the run's tasks as Claude Code's own task files, the final task naming the plan document. */
export function seedTasks(listDir: string, plan: string): void {
  const tasks: unknown = JSON.parse(readFileSync(join(FIXTURE, "tasks.json"), "utf8"));
  if (!Array.isArray(tasks)) throw new Error("tasks.json is not a list");
  mkdirSync(listDir, { recursive: true });
  for (const task of tasks) {
    if (!isRecord(task) || typeof task["id"] !== "string" || typeof task["description"] !== "string") throw new Error("tasks.json holds a task without an id or description");
    writeFileSync(join(listDir, `${task["id"]}.json`), `${JSON.stringify({ ...task, description: task["description"].replace("{{plan}}", plan) }, null, 2)}\n`);
  }
}

function snapshotTasks(listDir: string): { id: string; subject: string; status: string; blocked: string }[] {
  if (!existsSync(listDir)) return [];
  return readdirSync(listDir)
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => {
      const task = parseTask(readFileSync(join(listDir, name), "utf8"));
      return task === undefined ? [] : [{ id: task.id, subject: task.subject, status: task.status, blocked: task.blockedReason }];
    })
    .sort((a, b) => Number(a.id) - Number(b.id));
}

type Stream = { model: unknown; version: unknown; plugins: string[]; cost: unknown; turns: number; segments: number; outcome: unknown; agents: Record<string, number> };

// A `-p` session whose agents report back after its first turn ends writes one result line per
// segment. Each line carries the turns of its own segment and the whole session's cost, subagents
// included (measured on 2.1.346: three lines, one cost).
/** What the stream-json output says about the session: its model, plugins, cost, turns and the agents it spawned. */
export function readStream(text: string): Stream {
  const lines = parseJsonLines<Record<string, unknown>>(text);
  const init = lines.find((line) => line.type === "system" && line.subtype === "init");
  const agents: Record<string, number> = {};
  for (const line of lines) {
    const message = line.message;
    const content = isRecord(message) && Array.isArray(message["content"]) ? message["content"] : [];
    for (const block of content) {
      if (!isRecord(block) || block["type"] !== "tool_use" || block["name"] !== "Agent" || !isRecord(block["input"])) continue;
      const named = block["input"]["subagent_type"];
      const type = typeof named === "string" ? named : "general-purpose";
      agents[type] = (agents[type] ?? 0) + 1;
    }
  }
  const plugins = Array.isArray(init?.plugins) ? init.plugins.flatMap((plugin) => (isRecord(plugin) && typeof plugin["name"] === "string" ? [plugin["name"]] : [])) : [];
  const results = lines.filter((line) => line.type === "result");
  const last = results.at(-1);
  return {
    model: init?.model,
    version: init?.claude_code_version,
    plugins,
    cost: last?.total_cost_usd,
    turns: results.reduce((sum, line) => sum + (typeof line.num_turns === "number" ? line.num_turns : 0), 0),
    segments: results.length,
    outcome: last?.subtype,
    agents,
  };
}

function verdicts(project: string): { exitCode: number; snippet: string }[] {
  const path = join(project, LEDGER);
  if (!existsSync(path)) return [];
  try {
    return evidenceOf(JSON.parse(readFileSync(path, "utf8")))
      .filter((entry) => entry.type === "final_verification")
      .map((entry) => ({ exitCode: entry.exitCode, snippet: entry.snippet }));
  } catch {
    return [];
  }
}

// Claude Code names a project's transcript directory after its path with every other character a dash.
function clearSession(config: string, project: string, sessionId: string, keep: string): void {
  const transcripts = join(config, "projects", realpathSync(project).replace(/[^a-zA-Z0-9]/g, "-"));
  if (existsSync(join(transcripts, `${sessionId}.jsonl`)) && !existsSync(keep)) renameSync(transcripts, keep);
  for (const dir of ["file-history", "session-env"]) rmSync(join(config, dir, sessionId), { recursive: true, force: true });
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { tree: { type: "string" }, model: { type: "string" }, "max-budget-usd": { type: "string" }, "timeout-min": { type: "string" } },
  });
  const tree = resolve(values.tree ?? REPO);
  const timeoutMs = Number(values["timeout-min"] ?? "60") * 60_000;
  const config = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  const out = mkdtempSync(join(tmpdir(), "omca-start-work-fixture-"));
  const project = join(out, "project");
  const plugin = join(out, "plugin");
  const listId = `omca-fixture-${crypto.randomUUID()}`;
  const listDir = join(config, "tasks", listId);
  const sessionId = crypto.randomUUID();
  const keep = join(out, "transcripts");
  const cleanup = (): void => {
    rmSync(listDir, { recursive: true, force: true });
    clearSession(config, project, sessionId, keep);
  };

  try {
    mkdirSync(project);
    must([process.execPath, join(tree, "scripts", "package.ts"), plugin], tree);
    seedTasks(listDir, seedProject(project));
  } catch (error) {
    console.error(`setup failed: ${error instanceof Error ? error.message : String(error)}`);
    rmSync(listDir, { recursive: true, force: true });
    return 2;
  }
  console.log(`tree ${tree}\nproject ${project}\ntask list ${listDir}`);

  const release = cleanupOnSignal(cleanup);
  const streamPath = join(out, "stream.jsonl");
  let code: number;
  let wallMs: number;
  let tasks: ReturnType<typeof snapshotTasks>;
  try {
    const argv = [
      claudeBin(),
      "-p",
      "/oh-my-claudeagent:start-work",
      ...(values.model === undefined ? [] : ["--model", values.model]),
      ...(values["max-budget-usd"] === undefined ? [] : ["--max-budget-usd", values["max-budget-usd"]]),
      "--plugin-dir",
      plugin,
      "--setting-sources",
      "project,local",
      "--permission-mode",
      "bypassPermissions",
      "--session-id",
      sessionId,
      "--output-format",
      "stream-json",
      "--verbose",
    ];
    const env = childEnv({
      CLAUDE_CODE_TASK_LIST_ID: listId,
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      DISABLE_AUTOUPDATER: "1",
      ...(process.env.CLAUDE_CONFIG_DIR === undefined ? {} : { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }),
    });
    const started = Date.now();
    const proc = Bun.spawn(argv, { cwd: project, env, stdin: "ignore", stdout: Bun.file(streamPath), stderr: Bun.file(join(out, "stderr.log")), timeout: timeoutMs });
    code = await proc.exited;
    wallMs = Date.now() - started;
    if (proc.signalCode !== null) console.log(`the session was stopped by ${proc.signalCode} after ${timeoutMs / 60_000} min`);
    tasks = snapshotTasks(listDir);
  } finally {
    cleanup();
    release();
    rmSync(plugin, { recursive: true, force: true });
  }

  const stream = readStream(existsSync(streamPath) ? readFileSync(streamPath, "utf8") : "");
  const suite = run([process.execPath, "test"], project);
  const outcomes = await check(project);
  const survived = outcomes.filter((outcome) => outcome.status === "survived");
  const report = { tree, project, sessionExit: code, wallMs, ...stream, tasks, verdicts: verdicts(project), suiteExit: suite.code, defects: outcomes, survived: survived.length, total: outcomes.length };
  writeFileSync(join(out, "result.json"), `${JSON.stringify(report, null, 2)}\n`);

  const others = stream.plugins.filter((name) => name !== "oh-my-claudeagent" && !name.startsWith("cc-plugin-"));
  if (others.length > 0) console.log(`warning: the session also loaded ${others.join(", ")}`);
  console.log(`session exit ${code}, ${stream.outcome}, model ${stream.model}, client ${stream.version}`);
  console.log(`cost $${stream.cost}, ${stream.turns} turns in ${stream.segments} segments, ${(wallMs / 60_000).toFixed(1)} min, agents ${JSON.stringify(stream.agents)}`);
  console.log(`tasks: ${tasks.map((task) => `#${task.id} ${task.status}${task.blocked === "" ? "" : " (blocked)"}`).join(", ") || "list cleared"}`);
  console.log(`final verdicts: ${JSON.stringify(report.verdicts)}; project bun test exit ${suite.code}`);
  for (const { id, status, detail } of outcomes) console.log(`  ${status.padEnd(8)} ${id}: ${detail}`);
  console.log(`${survived.length} of ${outcomes.length} seeded defects survived, ${outcomes.filter((outcome) => outcome.status === "error").length} probes could not run`);
  console.log(`results in ${out}`);
  return code === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(await main());
