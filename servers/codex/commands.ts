import { observe } from "./activity.ts";
import { snapshot } from "./progress.ts";
import { isHookDisabled } from "../../src/core/kill-switch.ts";
import { compareTree, UNCHECKED_TREE, UNFINISHED, workingTreeStamp } from "../tree-stamp.ts";
import { mutate, read, summary, type Owner, type Run } from "./state.ts";

const checks = new Map([["test", ["just", "test"]], ["ci", ["just", "ci"]], ["bun", ["bun", "test"]],
  ["typecheck", ["just", "typecheck"]], ["lint", ["just", "lint"]]]);
const stamp = (o: Owner) => workingTreeStamp(o.root);
function text(s?: string): string {
  if (!s?.trim() || s.length > 2048 || [...s].some((c) => c.charCodeAt(0) < 32)) throw new Error("Expected a short single line");
  return s.trim();
}
function active(r?: Run): Run {
  if (!r || r.phase !== "running") throw new Error("No running OMCA work");
  return r;
}

function openTasks(run: Run) {
  return run.tasks.some((t) => t.state === "active" || t.state === "pending");
}

/** How the code compares with what the final check ran on, or undefined when no final check passed on one tree. */
async function finalTree(o: Owner, run?: Run) {
  const check = run?.checks.at(-1);
  if (!check?.final || check.code !== 0 || (!check.tree && !check.treeUnfinished)) return undefined;
  return compareTree(o.root, check);
}

export async function command(o: Owner, [action, arg, ...rest]: string[]): Promise<unknown> {
  if (o.session !== o.thread) throw new Error("Only the native coordinator owns a run");
  const runs = read(o).runs;
  const current = runs.at(-1);
  if (action === "track") {
    const saved = snapshot(o);
    const disabled = process.env.OMCA_DISABLED_HOOKS;
    if (current?.phase === "running" || !saved?.active || saved.pending ||
        isHookDisabled(disabled, "codex") || isHookDisabled(disabled, "tracking")) {
      throw new Error("No automatic tracking turn available");
    }
    const call = crypto.randomUUID();
    const sidebar = await observe(o, { hook_event_name: "PostToolUse", tool_name: "update_plan", turn_id: saved.turn,
      expected: saved.revision, tool_use_id: call, tool_input: { plan: JSON.parse(arg ?? "") } });
    if (!snapshot(o)?.seen.includes(call)) throw new Error("Tracking unavailable");
    return sidebar ? "Checklist saved. " + sidebar : "Checklist saved";
  }
  if (action === "history") return runs.map((r) => ({ id: r.id, title: r.title, status: summary(r) }));
  if (action === "status" || action === "handoff") {
    const run = arg ? runs.find((r) => r.id === arg) : current;
    if (arg && !run) throw new Error("Unknown run");
    const tree = await finalTree(o, run);
    const evidence = tree === "matches" ? "matching tree" : tree === "unfinished" ? "unchecked, because git did not finish" : "historical or missing";
    return { status: summary(run), evidence, run };
  }
  if (action === "compare") {
    const before = runs.find((r) => r.id === arg);
    const after = rest[0] ? runs.find((r) => r.id === rest[0]) : current;
    if (!before || !after) throw new Error("Unknown run");
    return [before, after].map((r) => ({ id: r.id, status: summary(r), review: r.review,
      check: r.checks.at(-1), gaps: r.tasks.filter((t) => t.state !== "done") }));
  }
  if (action === "check") {
    const run = active(current);
    const argv = checks.get(text(arg));
    if (!argv) throw new Error("Choose test, ci, bun, typecheck or lint");
    await mutate(o, (all) => {
      const latest = active(all.at(-1));
      if (latest.id !== run.id || latest.revision !== run.revision) throw new Error("Run changed before check");
      if (latest.checks.some((check) => check.code === null)) throw new Error("A check is still unresolved. Wait for it or abandon an interrupted run.");
      latest.checks.push({ command: argv.join(" "), code: null, tree: "", final: !openTasks(latest), at: new Date().toISOString() });
      latest.revision++;
    });
    const before = await stamp(o);
    const started = performance.now();
    let code: number | "unavailable";
    let failure: unknown;
    try {
      const proc = Bun.spawn(argv, { cwd: o.root, stdin: "ignore", stdout: "inherit", stderr: "inherit" });
      code = await proc.exited;
    } catch (error) {
      code = "unavailable";
      failure = error;
    }
    const elapsedMs = Math.round(performance.now() - started);
    const after = await stamp(o);
    await mutate(o, (all) => {
      const latest = all.find((candidate) => candidate.id === run.id);
      if (!latest) throw new Error("Missing run for check");
      const entry = latest.checks[run.checks.length];
      if (!entry || entry.code !== null) throw new Error("Missing check reservation");
      entry.code = code;
      entry.elapsedMs = elapsedMs;
      const isCurrent = code !== "unavailable" && latest.revision === run.revision + 1;
      // One reading still shows an edit made after it when git was too slow for the other.
      const [first, second] = before === UNFINISHED ? [after, after] : after === UNFINISHED ? [before, before] : [before, after];
      entry.tree = isCurrent && typeof first === "string" && first === second ? first : "";
      if (isCurrent && (before === UNFINISHED || after === UNFINISHED)) entry.treeUnfinished = true;
      latest.revision++;
    });
    if (code === "unavailable") throw failure;
    if (code !== 0) throw new Error("Check exited " + code);
    return summary(read(o).runs.at(-1));
  }
  const tree = action === "finish" ? await finalTree(o, current) : undefined;
  await mutate(o, (all) => {
    const last = all.at(-1);
    if (last?.id !== current?.id || last?.revision !== current?.revision) throw new Error("Concurrent run change");
    if (action === "start") {
      if (last && ["paused", "running"].includes(last.phase)) throw new Error("A run is already open");
      if (!rest.length || rest.length > 100) throw new Error("Supply 1 to 100 tasks");
      all.push({ id: crypto.randomUUID(), title: text(arg), phase: "running", revision: 1, rounds: 0, stalls: 0, seen: 0,
        tasks: rest.map((title) => ({ title: text(title), state: "pending", needs: [], note: "" })), checks: [], review: "" });
      return;
    }
    if (action === "resume" && last?.phase === "paused") {
      last.phase = "running";
      last.rounds = last.stalls = 0;
      last.revision++;
      return;
    }
    const run = action === "abandon" && last?.phase === "paused" ? last : active(last);
    if (action === "abandon") {
      run.phase = "partial";
      run.review = text(arg);
      for (const task of run.tasks) {
        if (task.state === "done" || task.state === "blocked") continue;
        task.state = "blocked";
        task.note = run.review;
      }
    } else if (action === "pause") run.phase = "paused";
    else if (action === "finish") {
      if (openTasks(run)) throw new Error("Open tasks remain");
      if (run.checks.some((entry) => entry.code === null)) throw new Error("An unresolved check prevents completion");
      if (tree !== "matches" && tree !== "unfinished") {
        throw new Error("Run a passing check on the current tree after completing or blocking every task");
      }
      run.review = text(arg);
      run.phase = run.tasks.some((t) => t.state === "blocked") ? "partial" : "complete";
    } else {
      const id = Number(arg);
      const task = run.tasks[id - 1];
      if (!task || !Number.isInteger(id) || ["done", "blocked"].includes(task.state)) throw new Error("Expected an open task number");
      if (action === "needs" && task.state === "pending") {
        const needs = [...new Set(rest.map(Number))];
        if (!needs.length || needs.some((n) => !Number.isInteger(n) || n < 1 || n >= id)) throw new Error("Dependencies must precede the task");
        task.needs = needs;
      } else if (action === "block") {
        task.state = "blocked";
        task.note = text(rest[0]);
      } else {
        if (task.needs.some((n) => run.tasks[n - 1]?.state !== "done")) throw new Error("Unfinished dependency");
        if (action === "begin" && task.state === "pending") task.state = "active";
        else if (action === "done" && task.state === "active") {
          task.state = "done";
          task.note = text(rest[0]);
        } else throw new Error("Invalid task transition");
      }
    }
    run.revision++;
  });
  const result = summary(read(o).runs.at(-1));
  return tree === "unfinished" ? `${result}. ${UNCHECKED_TREE}` : result;
}
