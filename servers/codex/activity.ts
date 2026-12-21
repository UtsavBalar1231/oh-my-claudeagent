import { createHash } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { withLock, writeFileAtomic } from "../io.ts";
import { contained, readLocal } from "../local-state.ts";
import { isRecord } from "../../src/core/tool-input.ts";
import type { Owner } from "./state.ts";

type Step = { id: number; title: string; state: "pending" | "active" | "done" | "blocked"; needs: number[] };
type Snapshot = {
  version: 1; revision: number; turn: string; active: boolean; updated: number; steps: Step[];
  agents: { id: string; role: string; active: boolean }[];
  seen: string[]; failure?: number; previousFailure?: number; pending?: string; editing?: boolean;
};
const key = (s: string) => createHash("sha256").update(s).digest("hex");
const safe = (s: unknown) => typeof s === "string" && /^[\w.:-]{1,128}$/.test(s) ? s : "";
// Stdio MCP may omit CODEX_HOME. Installed hooks and the provider share the same plugin cache.
function dir() {
  const cache = resolve(import.meta.dir, "../../../..");
  const installed = basename(cache) === "cache" && basename(dirname(cache)) === "plugins";
  const home = installed ? dirname(dirname(cache)) : process.env.CODEX_HOME || join(homedir(), ".codex");
  return join(realpathSync.native(home), "omca", "progress");
}
function file(o: Owner) {
  return join(dir(), key(JSON.stringify([o.root, o.session, o.thread])) + ".json");
}

export function snapshot(o: Owner): Snapshot | undefined {
  try {
    const bytes = readLocal(dir(), file(o), 256 * 1024);
    if (!bytes) return;
    const s: Snapshot = JSON.parse(bytes.toString());
    if (s.version !== 1 || !Number.isSafeInteger(s.revision) || !Array.isArray(s.steps) || s.steps.length > 100 ||
      !s.steps.every((t) => typeof t.title === "string" && Number.isSafeInteger(t.id) && Array.isArray(t.needs) &&
        t.needs.every(Number.isSafeInteger) && ["pending", "active", "done", "blocked"].includes(t.state)) ||
      !Array.isArray(s.agents) || !s.agents.every((a) => safe(a.id) && safe(a.role)) || !Array.isArray(s.seen)) return;
    return s;
  } catch { return; }
}

export function checklist(plan: unknown, previous: Step[] = []): Step[] {
  if (!Array.isArray(plan) || !plan.length || plan.length > 100) throw new Error("Expected 1 to 100 steps");
  const ids = new Map<number, Step>();
  let next = Math.max(0, ...previous.map((t) => t.id));
  for (const item of plan) {
    if (!isRecord(item) || typeof item.step !== "string" || !["pending", "in_progress", "completed"].includes(String(item.status))) throw new Error("Invalid step");
    const raw = item.step.replace(/\p{C}/gu, " ").trim();
    const match = raw.match(/^(?:#(\d+)\s+)?(\[blocked\]\s+)?(.+?)(?:\s+\[after (#[0-9]+(?:,\s*#[0-9]+)*)\])?$/i);
    if (!match || !match[3] || match[3].length > 240) throw new Error("Invalid task title");
    const title = match[3];
    const prior = previous.find((t) => t.title === title && !ids.has(t.id));
    const id = match[1] ? Number(match[1]) : prior?.id ?? ++next;
    if (!Number.isSafeInteger(id) || id < 1 || ids.has(id)) throw new Error("Duplicate or invalid task ID");
    next = Math.max(next, id);
    const before = previous.find((t) => t.id === id);
    const needs = match[4]?.split(/,\s*/).map((v) => Number(v.slice(1))) ?? before?.needs ?? [];
    const state = match[2] ? "blocked" : item.status === "completed" ? "done" : item.status === "in_progress" ? "active" : "pending";
    if (needs.some((n) => !ids.has(n) || ((state === "done" || state === "active") && ids.get(n)?.state !== "done"))) {
      throw new Error("Dependencies must precede the task and finish first");
    }
    if (before?.state === "done" && state !== "done") throw new Error("Completed work cannot be reopened");
    ids.set(id, { id, title, state, needs });
  }
  if (previous.some((t) => !ids.has(t.id))) throw new Error("Keep existing task IDs");
  return [...ids.values()];
}

export function describe(s?: Snapshot) {
  if (!s) return "";
  const roles = s.agents.map((a) => a.role + (a.active && s.active ? " started" : " last seen")).join(", ");
  return [s.steps.length ? "Automatic checklist (saved, no continuation)" : "",
    ...s.steps.map((t) => "#" + t.id + " " + t.state + " " + t.title + (t.needs.length ? " after " + t.needs.join(",") : "")),
    roles && "Observed agents · " + roles, (s.failure ?? s.previousFailure) !== undefined && "Last observed failure · exit " + (s.failure ?? s.previousFailure)].filter(Boolean).join("\n");
}

export async function observe(o: Owner, input: Record<string, unknown>) {
  const event = input.hook_event_name;
  const turn = safe(input.turn_id);
  const agent = safe(input.agent_id);
  const tool = input.tool_name;
  const plan = (event === "PostToolUse" || event === "PreToolUse") && tool === "update_plan" && !input.agent_id;
  const response = isRecord(input.tool_response) ? input.tool_response : {};
  const code = response.exit_code ?? response.exitCode;
  const failed = event === "PostToolUse" && ["Bash", "shell", "exec_command", "shell_command"].includes(String(tool)) &&
    typeof code === "number" && Number.isSafeInteger(code) && code !== 0;
  if (!turn || (input.agent_id && !agent) || (event === "PostToolUse" && !plan && !failed)) return;
  if (event !== "UserPromptSubmit" && event !== "Stop" && event !== "Interrupt" && !plan && !failed &&
    !(agent && (event === "SubagentStart" || event === "SubagentStop"))) return;
  const path = file(o);
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  if (contained(path, dir()) !== path || contained(path + ".lock", dir()) !== path + ".lock") return;
  return withLock(path + ".lock", () => {
    const s = snapshot(o) ?? { version: 1, revision: 0, turn, active: true, updated: 0, steps: [], agents: [], seen: [] } as Snapshot;
    if (event === "UserPromptSubmit") {
      if (s.turn === turn && s.revision) return;
      s.turn = turn;
      s.active = true;
      s.agents = s.agents.map((a) => ({ ...a, active: false }));
      if (s.failure !== undefined) s.previousFailure = s.failure;
      delete s.pending;
      s.editing = input.editing === true;
      delete s.failure;
      s.seen = [];
    } else if (!s.active || (!agent && s.turn !== turn)) return;
    else if (event === "Stop" || event === "Interrupt") s.active = false;
    else if (plan) {
      const call = safe(input.tool_use_id);
      if (!call || s.seen.includes(call) || !isRecord(input.tool_input)) return;
      if (input.expected !== undefined && input.expected !== s.revision) throw new Error("Stale progress revision");
      if (event === "PreToolUse") {
        s.pending = call;
      } else {
        if (s.pending && s.pending !== call) return;
        s.steps = checklist(input.tool_input.plan, s.editing || s.seen.some((id) => !id.startsWith("stop:")) ? s.steps : []);
        s.seen = [...s.seen.slice(-99), call];
        if (s.pending) s.pending = "closed";
      }
    } else if (failed) s.failure = code;
    else if (agent) {
      const prior = s.agents.find((a) => a.id === agent);
      if (prior && !prior.active && event === "SubagentStart" && s.seen.includes("stop:" + agent)) return;
      if (event === "SubagentStop") s.seen = [...s.seen.slice(-99), "stop:" + agent];
      s.agents = [...s.agents.filter((a) => a.id !== agent).slice(-31),
        { id: agent, role: safe(input.agent_type) || prior?.role || "agent", active: event === "SubagentStart" }];
    }
    s.revision++;
    s.updated = Date.now();
    const json = JSON.stringify(s);
    if (Buffer.byteLength(json) <= 256 * 1024) writeFileAtomic(path, json);
  }, 400);
}
