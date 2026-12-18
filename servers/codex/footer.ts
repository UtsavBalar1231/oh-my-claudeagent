import { snapshot as savedProgress } from "./activity.ts";
import { basename } from "node:path";
import { branchOfPorcelainV2, formatResetTime, parsePorcelainV2, statusGlyphs } from "../../src/core/status-line.ts";
import { isRecord } from "../../src/core/tool-input.ts";
import { formatTokens } from "../../src/core/ui-kit.ts";
import { owner, read } from "./state.ts";

export const footerUri = "ui://omca/footer";

function clean(value: unknown, max = 36): string {
  if (typeof value !== "string") return "";
  const chars = Array.from(value.replace(/\p{C}/gu, "").trim());
  return chars.length > max ? "…" + chars.slice(1 - max).join("") : chars.join("");
}

let cached: { root: string; at: number; output: string } | undefined;
function gitStatus(root: string): string {
  if (cached?.root === root && performance.now() - cached.at < 5000) return cached.output;
  let output = "";
  try {
    const result = Bun.spawnSync(["git", "--no-optional-locks", "-c", "core.fsmonitor=false", "status",
      "--porcelain=v2", "--branch", "--no-ahead-behind", "--ignore-submodules=all"], {
      cwd: root, timeout: 300, maxBuffer: 512 * 1024, stdin: "ignore", stderr: "ignore", stdout: "pipe", windowsHide: true,
    });
    if (result.exitCode === 0) output = result.stdout.toString();
  } catch {
    // A workspace can be displayed without Git.
  }
  cached = { root, at: performance.now(), output };
  return output;
}

const muted = "#888d9b";
const text = (color: string, value: string) => ({ type: "text", props: { color }, children: [value] });
type Piece = ReturnType<typeof text>;
const bar = (...children: Piece[]) => ({ type: "row", props: { gap: 0 }, children: children.filter((item) => item.children[0]) });
const group = (...children: (Piece | ReturnType<typeof bar>)[]) => ({ type: "row", props: { gap: 1 }, children });
type Group = ReturnType<typeof group>;
const row = (children: Group[]) => ({ type: "row", props: { gap: 2, wrap: "wrap", rowGap: 0 }, children });

export function footer(meta: unknown) {
  const snapshot = isRecord(meta) && meta["com.openai/codex-statusline-state"];
  if (!isRecord(snapshot)) return null;
  const thread = snapshot.thread;
  if (!isRecord(thread) || !isRecord(thread.workspace)) return null;
  try {
    const o = owner(thread.workspace.cwd, thread.id, thread.id);
    const run = read(o).runs.at(-1);
    const { g, tier } = statusGlyphs(process.env);
    const app = isRecord(snapshot.app) ? snapshot.app : {};
    const compact = process.env.OMCA_COMPACT === "1";
    const session: Group[] = [];
    const workspace: Group[] = [];
    const usage: Group[] = [];
    function meter(value: number, width: number, color?: string): [ReturnType<typeof bar>, Piece] {
      const pct = Math.max(0, Math.min(100, Math.round(value)));
      const filled = Math.round(width * pct / 100);
      const tone = color ?? (pct >= 85 ? "red" : pct >= 60 ? "yellow" : "green");
      return [bar(text(tone, g.filled.repeat(filled)), text("#666b79", g.empty.repeat(width - filled))), text(tone, pct + "%")];
    }
    if (isRecord(thread.model)) {
      const model = thread.model;
      const name = clean(model.display_name);
      const effort = clean(model.reasoning_level);
      if (name) session.push(group(text("cyan", g.model + " " + name)));
      if (!compact && effort) session.push(group(text("yellow", g.effort + " " + effort)));
      const tierName = clean(model.service_tier_display_name);
      if (!compact && tierName) session.push(group(text("magenta", tierName)));
    }
    const saved = savedProgress(o);
    const live = saved?.active && Date.now() - saved.updated < 3600000 ? saved : undefined;
    const managed = run?.phase === "running" ? run : undefined;
    const tasks = managed ? managed.tasks.map((t, i) => ({ ...t, id: i + 1 })) : live?.seen.some((id) => !id.startsWith("stop:")) ? live.steps : [];
    const active = tasks.find((t) => t.state === "active");
    const blocked = tasks.filter((t) => t.state === "blocked").length;
    const done = tasks.filter((t) => t.state === "done").length;
    const agents = live?.agents.filter((a) => a.active) ?? [];
    if ((tasks.length && done < tasks.length) || agents.length) {
      const work: Group[] = [];
      const detail: Group[] = [];
      if (tasks.length) {
        const tone = blocked ? "yellow" : "cyan";
        const [track] = meter(done * 100 / tasks.length, 12, tone);
        work.push(group(text(tone, managed ? "running" : "OMCA"), track, text(tone, done + "/" + tasks.length)));
        if (active) work.push(group(text("primary", "#" + active.id + " " + clean(active.title, 40))));
      }
      if (blocked) detail.push(group(text("yellow", blocked + " blocked")));
      const last = managed?.checks.at(-1);
      if (last) detail.push(group(text(last.code === null ? "yellow" : last.code ? "red" : "green",
        (last.code === null ? "…" : last.code === "unavailable" ? "unavailable" : last.code ? "exit " + last.code : tier === "ascii" ? "pass" : "✓") + " " + clean(last.command, 18))));
      if (live?.failure !== undefined) detail.push(group(text("red", "Shell exit " + live.failure)));
      for (const agent of agents.slice(0, 3)) detail.push(group(text("cyan", (tier === "ascii" ? "* " : "◉ ") + clean(agent.role, 18))));
      if (agents.length > 3) detail.push(group(text(muted, "+" + (agents.length - 3))));
      const info = session.slice(0, 1);
      const branch = clean(branchOfPorcelainV2(gitStatus(o.root)), 18);
      if (branch) info.push(group(text("status-branch", g.branch + " " + branch)));
      const ctx = isRecord(thread.usage) && thread.usage.context;
      if (isRecord(ctx) && typeof ctx.used_percentage === "number" && Number.isFinite(ctx.used_percentage)) info.push(group(...meter(ctx.used_percentage, 8)));
      const rows = [work, detail, compact ? [] : info].filter((r) => r.length);
      return app.ui_extensions_version ? { type: "col", props: { gap: 0 }, children: rows.map(row) } : row(rows.flat());
    }
    if (!compact && isRecord(thread.permissions)) {
      const mode = clean(thread.permissions.display_name);
      if (mode) session.push(group(text("status-mode", mode)));
    }
    const context = isRecord(thread.usage) && thread.usage.context;
    if (isRecord(context) && typeof context.used_percentage === "number" && Number.isFinite(context.used_percentage)) {
      const size = context.context_window_size;
      const [track, percent] = meter(context.used_percentage, 12);
      if (compact) session.push(group(percent));
      else workspace.push(group(track, percent,
        ...(typeof size === "number" && size > 0 ? [text(muted, formatTokens(size))] : [])));
    }
    const status = gitStatus(o.root);
    const branch = clean(branchOfPorcelainV2(status), compact ? 14 : 36);
    if (compact) {
      if (!run && branch) session.push(group(text("status-branch", g.branch + " " + branch)));
      return row(session);
    }
    if (branch) {
      const { modified, staged, untracked } = parsePorcelainV2(status);
      const parts = [text("status-branch", g.branch + " " + branch)];
      if (modified) parts.push(text("yellow", "~" + modified));
      if (staged) parts.push(text("green", "+" + staged));
      if (untracked) parts.push(text("cyan", "?" + untracked));
      workspace.push(group(...parts));
    }
    workspace.push(group(text(muted, g.folder + " " + clean(basename(o.root)))));
    const cost = isRecord(thread.usage) && thread.usage.cost;
    if (isRecord(cost) && typeof cost.total_cost_usd === "number" && Number.isFinite(cost.total_cost_usd)) {
      usage.push(group(text("magenta", "$" + cost.total_cost_usd.toFixed(2))));
    }
    const limits = isRecord(snapshot.account) && snapshot.account.rate_limits;
    if (Array.isArray(limits)) {
      const limit = limits.find((v) => isRecord(v) && v.limit_id === "codex") ?? limits[0];
      if (isRecord(limit)) for (const window of [limit.primary_limit, limit.secondary_limit]) {
        if (!isRecord(window) || typeof window.used_percent !== "number" || !Number.isFinite(window.used_percent)) continue;
        const name = window.window_minutes === 300 ? "5h" : window.window_minutes === 10080 ? "7d" : "";
        if (!name) continue;
        const reset = typeof window.resets_at === "number" ? formatResetTime(window.resets_at, new Date()) : "";
        usage.push(group(text("status-limit", name), ...meter(window.used_percent, 10),
          ...(reset ? [text(muted, reset)] : [])));
      }
    }
    const rows = [session, workspace, usage].filter((items) => items.length);
    return typeof app.ui_extensions_version === "number" && app.ui_extensions_version >= 1
      ? { type: "col", props: { gap: 0 }, children: rows.map(row) }
      : row(rows.flat());
  } catch {
    return null;
  }
}
