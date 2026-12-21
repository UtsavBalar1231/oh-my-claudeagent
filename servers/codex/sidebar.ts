import { join } from "node:path";
import { isHookDisabled } from "../../src/core/kill-switch.ts";
import { withLock, writeFileAtomic } from "../io.ts";
import { contained, readLocal } from "../local-state.ts";
import { dir, file, progressBase, save, snapshot, taskView, type Snapshot } from "./progress.ts";
import type { Owner, Run } from "./state.ts";

const limit = 256 * 1024;
const pathFor = (o: Owner) => join(progressBase(o), "Tasks.md");
const disabled = () => ["codex", "tracking", "sidebar"].some((key) => isHookDisabled(process.env.OMCA_DISABLED_HOOKS, key));

export function sidebarPath(o: Owner) {
  try {
    const path = pathFor(o);
    if (!disabled() && readLocal(dir(), path, limit)) return path;
  } catch {
    // A missing preview must not prevent reading task status.
  }
  return undefined;
}

function literal(title: string) {
  const clean = Array.from(title.replace(/\s|\p{C}/gu, " ")).slice(0, 240).join("").trim();
  const fence = "`".repeat(1 + Math.max(0, ...Array.from(clean.matchAll(/`+/g), (m) => m[0].length)));
  return fence + " " + clean + " " + fence;
}

function render(view: ReturnType<typeof taskView>) {
  const { tasks, done, blocked, managed, current, agents, live } = view;
  const filled = Math.round(done * 10 / tasks.length);
  const phase = managed?.phase ?? (done === tasks.length ? "complete" : current ? "in progress" : "saved");
  const lines = ["# OMCA · Tasks", "", "**" + done + "/" + tasks.length + " done** · " + phase +
    (blocked ? " · " + blocked + " blocked" : ""), "", "▰".repeat(filled) + "▱".repeat(10 - filled), ""];
  for (const t of tasks) {
    const state = t.state === "active" ? (current ? "**Now** " : "Last active ") : t.state === "blocked" ? "**Blocked** " : "";
    const after = t.needs.length ? " · after " + t.needs.map((id) => "#" + id).join(", ") : "";
    lines.push("- [" + (t.state === "done" ? "x" : " ") + "] #" + t.id + " " + state + literal(t.title) + after);
  }
  const check = managed?.checks.at(-1);
  if (check) lines.push("", "Last check · " + (check.code === null ? "unresolved" : check.code === "unavailable" ? "unavailable" : "exit " + check.code));
  if (current && live?.failure !== undefined) lines.push("", "Shell exit " + live.failure);
  if (agents.length) lines.push("", "Active agents · " + agents.slice(0, 8).map((a) => literal(a.role)).join(", ") +
    (agents.length > 8 ? " +" + (agents.length - 8) : ""));
  lines.push("", "If you see **Snapshot**, focus the pane and press **Enter** for live updates.");
  return lines.join("\n") + "\n";
}

// Both producers hold the snapshot lock. A preview is disposable and never feeds state back.
export function publish(o: Owner, saved: Snapshot, run: Run | undefined, accepted: boolean) {
  if (disabled()) return;
  const view = taskView(run, saved);
  if (!view.tasks.length || (!saved.sidebarRequested && view.tasks.length < 2)) return;
  const path = pathFor(o);
  const before = readLocal(dir(), path, limit);
  const markdown = render(view);
  if (Buffer.byteLength(markdown) > limit) return;
  if (before?.toString() !== markdown) writeFileAtomic(path, markdown);
  if (!accepted || saved.sidebarRequested || !view.current || view.done === view.tasks.length ||
      isHookDisabled(process.env.OMCA_DISABLED_HOOKS, "chat")) return;
  saved.sidebarRequested = true;
  save(o, saved);
  return "Unless the user declined the sidebar, use codex_tui.open_in_codex once if available with " +
    JSON.stringify({ target: { type: "file", path } }) +
    ". Never reopen it unless asked. If unavailable, continue silently.";
}

export async function refreshManaged(o: Owner, run: Run) {
  if (disabled() || !snapshot(o)) return;
  const path = file(o);
  if (contained(path + ".lock", dir()) !== path + ".lock") return;
  await withLock(path + ".lock", () => {
    const saved = snapshot(o);
    if (!saved) return;
    if (saved.managedId !== run.id) {
      saved.managedId = run.id;
      save(o, saved);
    }
    publish(o, saved, run, false);
  }, 400);
}
