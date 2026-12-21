import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { writeFileAtomic } from "../io.ts";
import { readLocal } from "../local-state.ts";
import type { Owner, Run } from "./state.ts";

type Step = { id: number; title: string; state: "pending" | "active" | "done" | "blocked"; needs: number[] };
export type Snapshot = {
  sidebarRequested?: boolean; managedId?: string;
  version: 1; revision: number; turn: string; active: boolean; updated: number; steps: Step[];
  agents: { id: string; role: string; active: boolean }[];
  seen: string[]; failure?: number; previousFailure?: number; pending?: string; editing?: boolean;
};
const key = (s: string) => createHash("sha256").update(s).digest("hex");
export const safe = (s: unknown) => typeof s === "string" && /^[\w.:-]{1,128}$/.test(s) ? s : "";
// Stdio MCP may omit CODEX_HOME. Installed hooks and the provider share the same plugin cache.
export function dir() {
  const cache = resolve(import.meta.dir, "../../../..");
  const installed = basename(cache) === "cache" && basename(dirname(cache)) === "plugins";
  const home = installed ? dirname(dirname(cache)) : process.env.CODEX_HOME || join(homedir(), ".codex");
  return join(realpathSync.native(home), "omca", "progress");
}
export function progressBase(o: Owner) {
  return join(dir(), key(JSON.stringify([o.root, o.session, o.thread])));
}
export const file = (o: Owner) => progressBase(o) + ".json";

export function save(o: Owner, s: Snapshot) {
  const json = JSON.stringify(s);
  if (Buffer.byteLength(json) > 256 * 1024) throw new Error("Oversized progress snapshot");
  writeFileAtomic(file(o), json);
}

export function snapshot(o: Owner): Snapshot | undefined {
  try {
    const bytes = readLocal(dir(), file(o), 256 * 1024);
    if (!bytes) return;
    const s: Snapshot = JSON.parse(bytes.toString());
    if (s.version !== 1 || !Number.isSafeInteger(s.revision) || !safe(s.turn) ||
      !Number.isSafeInteger(s.updated) || typeof s.active !== "boolean" ||
      (s.sidebarRequested !== undefined && typeof s.sidebarRequested !== "boolean") ||
      (s.managedId !== undefined && !safe(s.managedId)) ||
      !Array.isArray(s.steps) || s.steps.length > 100 ||
      !s.steps.every((t) => typeof t.title === "string" && Number.isSafeInteger(t.id) && Array.isArray(t.needs) &&
        t.needs.every(Number.isSafeInteger) && ["pending", "active", "done", "blocked"].includes(t.state)) ||
      !Array.isArray(s.agents) || !s.agents.every((a) => safe(a.id) && safe(a.role) && typeof a.active === "boolean") ||
      !Array.isArray(s.seen) || !s.seen.every((id) => typeof id === "string")) return;
    return s;
  } catch { return; }
}

export function taskView(run?: Run, saved?: Snapshot) {
  const live = saved?.active && Date.now() - saved.updated < 3600000 ? saved : undefined;
  const managed = run && (run.phase === "running" || saved?.managedId === run.id) ? run : undefined;
  const current = managed ? managed.phase === "running" : !!live?.seen.some((id) => !id.startsWith("stop:"));
  const tasks: Step[] = managed ? managed.tasks.map((t, i) => ({ ...t, id: i + 1 })) : saved?.steps ?? [];
  const active = tasks.find((t) => t.state === "active");
  const blocked = tasks.filter((t) => t.state === "blocked").length;
  const done = tasks.filter((t) => t.state === "done").length;
  const agents = live?.agents.filter((a) => a.active) ?? [];
  return { managed, live, current, tasks, active, blocked, done, agents };
}
