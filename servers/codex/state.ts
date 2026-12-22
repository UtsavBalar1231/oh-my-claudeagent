import { refreshManaged } from "./sidebar.ts";
import { join, isAbsolute } from "node:path";
import { withLock, writeFileAtomic } from "../io.ts";
import { contained, readLocal, rootOf } from "../local-state.ts";
import { isRecord } from "../../src/core/tool-input.ts";

export type Owner = { root: string; session: string; thread: string };
export type Task = { title: string; needs: number[]; state: "pending" | "active" | "done" | "blocked"; note: string };
export type Check = { command: string; code: number | null | "unavailable"; tree: string; treeUnfinished?: boolean; at: string; final?: boolean; elapsedMs?: number };
export type Run = {
  id: string; title: string; tasks: Task[]; phase: "running" | "paused" | "partial" | "complete";
  revision: number; rounds: number; stalls: number; seen: number; checks: Check[]; review: string;
};
type Store = Owner & { version: 1; runs: Run[] };

function identity(value: unknown): string {
  if (typeof value !== "string" || !/^[\w-]{1,128}$/.test(value)) throw new Error("Native Codex identity required");
  return value;
}

export function owner(cwd: unknown, session: unknown, thread: unknown): Owner {
  if (typeof cwd !== "string" || !isAbsolute(cwd)) throw new Error("Absolute workspace path required");
  return { root: rootOf(cwd), session: identity(session), thread: identity(thread) };
}

function file(o: Owner): string {
  return join(o.root, ".omca/state/codex", identity(o.session) + ".json");
}

function validRun(r: unknown): r is Run {
  return isRecord(r) && typeof r.id === "string" && typeof r.title === "string" && typeof r.review === "string" &&
    ["running", "paused", "partial", "complete"].includes(String(r.phase)) &&
    [r.revision, r.rounds, r.stalls, r.seen].every(Number.isSafeInteger) &&
    Array.isArray(r.tasks) && r.tasks.length > 0 && r.tasks.length <= 100 &&
    r.tasks.every((t, i) => isRecord(t) && typeof t.title === "string" && typeof t.note === "string" &&
      ["pending", "active", "done", "blocked"].includes(String(t.state)) &&
      Array.isArray(t.needs) && t.needs.every((n) => Number.isInteger(n) && n > 0 && n <= i)) &&
    Array.isArray(r.checks) && r.checks.every((c) => isRecord(c) && typeof c.command === "string" &&
      typeof c.tree === "string" && typeof c.at === "string" &&
      (c.treeUnfinished === undefined || typeof c.treeUnfinished === "boolean") &&
      (c.final === undefined || typeof c.final === "boolean") &&
      (c.elapsedMs === undefined || (typeof c.elapsedMs === "number" && Number.isSafeInteger(c.elapsedMs) && c.elapsedMs >= 0)) && (c.code === null || c.code === "unavailable" || Number.isInteger(c.code)));
}

export function read(o: Owner): Store {
  const bytes = readLocal(o.root, file(o));
  if (!bytes) return { ...o, version: 1, runs: [] };
  const data = JSON.parse(bytes.toString());
  if (!isRecord(data) || data.version !== 1 || data.session !== o.session || data.thread !== o.thread ||
      data.root !== o.root || !Array.isArray(data.runs) || !data.runs.every(validRun)) {
    throw new Error("Invalid or foreign Codex run state");
  }
  return data as Store;
}

export async function mutate(o: Owner, change: (runs: Run[]) => void): Promise<void> {
  const path = file(o);
  if (contained(path, o.root) !== path || contained(path + ".lock", o.root) !== path + ".lock") throw new Error("Symlinked state");
  await withLock(path + ".lock", async () => {
    const store = read(o);
    change(store.runs);
    const text = JSON.stringify(store) + "\n";
    if (!store.runs.every(validRun) || Buffer.byteLength(text) > 4 * 1024 * 1024) throw new Error("Invalid or oversized state");
    writeFileAtomic(path, text);
    const run = store.runs.at(-1);
    if (run) await refreshManaged(o, run).catch(() => {});
  });
}

export function summary(run?: Run): string {
  if (!run) return "OMCA idle";
  const done = run.tasks.filter((t) => t.state === "done").length;
  const blocked = run.tasks.filter((t) => t.state === "blocked").length;
  const last = run.checks.at(-1);
  return `OMCA ${run.phase} · ${done}/${run.tasks.length} done · ${blocked} blocked · ${last ? last.code === null ? "check unresolved" : last.code === "unavailable" ? "check unavailable" : "last exit " + last.code : "unchecked"}`;
}
