import { snapshot as savedProgress } from "./activity.ts";
import { basename } from "node:path";
import { hostname } from "node:os";
import { gitSummary } from "./footer-git.ts";
import { formatResetTime, statusGlyphs } from "../../src/core/status-line.ts";
import { isRecord } from "../../src/core/tool-input.ts";
import { formatTokens } from "../../src/core/ui-kit.ts";
import { owner, read, type Owner } from "./state.ts";

export const footerUri = "ui://omca/footer";

function clean(value: unknown, max = 36): string {
  if (typeof value !== "string") return "";
  const chars = Array.from(value.replace(/\p{C}/gu, "").trim());
  return chars.length > max ? "…" + chars.slice(1 - max).join("") : chars.join("");
}

const muted = "#888d9b";
const text = (color: string, value: string) => ({ type: "text", props: { color }, children: [value] });
type Piece = ReturnType<typeof text>;
const bar = (...children: Piece[]) => ({ type: "row", props: { gap: 0 }, children: children.filter((item) => item.children[0]) });
const group = (...children: (Piece | ReturnType<typeof bar>)[]) => ({ type: "row", props: { gap: 1 }, children });
type Group = ReturnType<typeof group>;
const row = (children: Group[]) => ({ type: "row", props: { gap: 2, wrap: "wrap", rowGap: 0 }, children });

function meter(g: ReturnType<typeof statusGlyphs>["g"], value: number, width: number, tone: string) {
  const filled = Math.round(width * value / 100);
  return bar(text(tone, g.filled.repeat(filled)), text("#666b79", g.empty.repeat(width - filled)));
}

function workRow(o: Owner, { g, tier }: ReturnType<typeof statusGlyphs>): Group[] | undefined {
  let run;
  try {
    run = read(o).runs.at(-1);
  } catch {
    return [group(text("yellow", "OMCA state unavailable"))];
  }
  const saved = savedProgress(o);
  const live = saved?.active && Date.now() - saved.updated < 3600000 ? saved : undefined;
  const managed = run?.phase === "running" ? run : undefined;
  const tasks = managed ? managed.tasks.map((t, i) => ({ ...t, id: i + 1 })) : live?.seen.some((id) => !id.startsWith("stop:")) ? live.steps : [];
  const active = tasks.find((t) => t.state === "active");
  const blocked = tasks.filter((t) => t.state === "blocked").length;
  const done = tasks.filter((t) => t.state === "done").length;
  const agents = live?.agents.filter((a) => a.active) ?? [];
  if ((tasks.length && (managed || done < tasks.length)) || agents.length) {
    const work: Group[] = [];
    const detail: Group[] = [];
    if (tasks.length) {
      const tone = blocked ? "yellow" : "cyan";
      const track = meter(g, done * 100 / tasks.length, 12, tone);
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
    return [...work, ...detail];
  }
  return undefined;
}

export function footer(meta: unknown) {
  const snapshot = isRecord(meta) && meta["com.openai/codex-statusline-state"];
  if (!isRecord(snapshot)) return null;
  const thread = snapshot.thread;
  if (!isRecord(thread) || !isRecord(thread.workspace)) return null;
  try {
    const o = owner(thread.workspace.cwd, thread.id, thread.id);
    const glyphs = statusGlyphs(process.env);
    const { g } = glyphs;
    const app = isRecord(snapshot.app) ? snapshot.app : {};
    const compact = process.env.OMCA_COMPACT === "1";
    const rows: Group[][] = [];
    const progress = workRow(o, glyphs);
    if (progress) rows.push(progress);
    const config = isRecord(snapshot.config) ? snapshot.config : {};
    const selected = Array.isArray(config.statusline_items) ? config.statusline_items : undefined;
    const defaults = compact ? ["model", "git-branch", "context-used"] :
      ["model-with-reasoning", "permissions", "context-used", "context-window-size", "git-branch",
        "project-name", "estimated-thread-cost", "five-hour-limit", "weekly-limit"];
    const items = new Set(selected?.filter((id): id is string => typeof id === "string") ?? defaults);
    const model = isRecord(thread.model) ? thread.model : {};
    const account = isRecord(snapshot.account) ? snapshot.account : {};
    const usage = isRecord(thread.usage) ? thread.usage : {};
    const context = isRecord(usage.context) ? usage.context : {};
    const total = isRecord(usage.total) ? usage.total : {};
    const cost = isRecord(usage.cost) ? usage.cost : {};
    const limits = Array.isArray(account.rate_limits) ? account.rate_limits : [];
    const limit = limits.find((v) => isRecord(v) && v.limit_id === "codex");
    const windows = isRecord(limit) ? [limit.primary_limit, limit.secondary_limit].filter(isRecord) : [];
    const git = ["git-branch", "branch-changes", "pull-request-number"].some((id) => items.has(id))
      ? gitSummary(o.root, items) : undefined;
    const effort = clean(model.reasoning_level);
    const speed = clean(model.service_tier_display_name) ||
      (model.service_tier === "normal" ? "Standard" : clean(model.service_tier));
    const value = (color: string, label: string) => label ? group(text(color, label)) : undefined;
    const count = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
    const tokens = (n: unknown, label: string) => count(n) ? value("status-usage", formatTokens(n) + " " + label) : undefined;

    function percentage(label: string, used: number, remaining: boolean, reset = "") {
      const pct = Math.min(100, Math.max(0, Math.round(used)));
      const shown = remaining ? 100 - pct : pct;
      const tone = pct >= 85 ? "red" : pct >= 60 ? "yellow" : "green";
      const track = meter(g, shown, label === "Ctx" ? 6 : 4, tone);
      return group(text("status-limit", label), ...(compact ? [] : [track]), text(tone, shown + "%"),
        text(muted, remaining ? "left" : "used"), ...(!compact && reset ? [text(muted, reset)] : []));
    }

    const field = (id: string): Group | undefined => {
      switch (id) {
        case "model":
        case "model-with-reasoning": {
          const name = clean(model.display_name) || clean(model.id);
          if (!name) return;
          const parts = [text("status-model", g.model + " " + name)];
          if (id === "model-with-reasoning") {
            if (effort && !items.has("reasoning")) parts.push(text("yellow", effort));
            if (speed && speed !== "Standard" && !items.has("fast-mode")) parts.push(text("magenta", speed));
          }
          return group(...parts);
        }
        case "reasoning": return value("yellow", effort);
        case "fast-mode": return value("magenta", speed);
        case "daybreak": return model.access_program ? value("status-mode",
          model.access_program === "standard" ? "Daybreak off" : "Daybreak on") : undefined;
        case "raw-output": return app.display_mode === "raw" ? value("status-mode", "Raw output") : undefined;
        case "run-state": return isRecord(thread.agent) ? value("status-state", clean(thread.agent.state)) : undefined;
        case "permissions": return isRecord(thread.permissions) ? value("status-mode", clean(thread.permissions.display_name)) : undefined;
        case "approval-mode": {
          if (!isRecord(thread.approval)) return;
          const policy = clean(thread.approval.policy);
          return policy ? value("status-mode", "Approval " + policy + (thread.approval.reviewer === "auto-review" ? " (auto)" : "")) : undefined;
        }
        case "profile": return config.profile ? value("status-metadata", clean(config.profile)) : undefined;
        case "provider": return value("status-metadata", clean(model.provider));
        case "codex-version": return value("status-metadata", clean(app.cli_version));
        case "hostname": return value("status-metadata", clean(hostname()));
        case "thread-id": return value("status-thread", clean(thread.id, 128));
        case "thread-name": return value("status-thread", clean(thread.name, 52));
        case "thread-title": return value("status-thread", clean(thread.name, 52) || clean(thread.id, 128));
        case "workspace-headline": return isRecord(account.workspace) ? value("status-thread", clean(account.workspace.headline, 60)) : undefined;
        case "project-name": return value("status-path", g.folder + " " + clean(basename(o.root) || o.root));
        case "current-dir": {
          const cwd = isRecord(thread.workspace) ? thread.workspace.cwd : undefined;
          if (typeof cwd !== "string") return;
          return value("status-path", g.folder + " " + clean(basename(cwd) || cwd));
        }
        case "git-branch": {
          if (!git?.branch) return;
          const parts = [text("status-branch", g.branch + " " + clean(git.branch, compact ? 14 : 34))];
          const { modified, staged, untracked } = git.counts;
          if (!compact && modified) parts.push(text("yellow", "~" + modified));
          if (!compact && staged) parts.push(text("green", "+" + staged));
          if (!compact && untracked) parts.push(text("cyan", "?" + untracked));
          return group(...parts);
        }
        case "pull-request-number": return value("status-branch", git?.pr ?? "");
        case "branch-changes": return value("status-branch", git?.changes ?? "");
        case "context-remaining":
        case "context-used": return count(context.used_percentage)
          ? percentage("Ctx", context.used_percentage, id === "context-remaining") : undefined;
        case "context-window-size": return tokens(context.context_window_size, "window");
        case "total-input-tokens": return tokens(total.total_input_tokens, "in");
        case "total-output-tokens": return tokens(total.output_tokens, "out");
        case "used-tokens": {
          const input = total.total_input_tokens;
          const cached = total.cache_read_input_tokens;
          const output = total.output_tokens;
          if (!count(input) || !count(cached) || !count(output) || cached > input) return;
          return tokens(input - cached + output, "used");
        }
        case "thread-credits": return count(cost.total_credits) ? value("magenta", cost.total_credits.toFixed(2) + " credits") : undefined;
        case "estimated-thread-cost": return count(cost.total_cost_usd) ? value("magenta", "$" + cost.total_cost_usd.toFixed(2)) : undefined;
        case "five-hour-limit":
        case "weekly-limit": {
          const weekly = id === "weekly-limit";
          const window = windows.find((w) => w.window_minutes === (weekly ? 10080 : 300));
          if (!window || !count(window.used_percent)) return;
          const reset = count(window.resets_at) ? formatResetTime(window.resets_at, new Date()) : "";
          return percentage(weekly ? "7d" : "5h", window.used_percent, !!selected, reset);
        }
        default: return;
      }
    };

    const breaks = new Set(["context-remaining", "context-used"]);
    if (!selected) breaks.add(count(cost.total_cost_usd) ? "estimated-thread-cost" : "five-hour-limit");
    let line: Group[] = [];
    for (const id of items) {
      const part = field(id);
      if (!part) continue;
      if (!compact && line.length && breaks.has(id)) {
        rows.push(line);
        line = [];
      }
      line.push(part);
    }
    if (line.length) rows.push(line);
    if (!rows.length) return null;
    return typeof app.ui_extensions_version === "number" && app.ui_extensions_version >= 1 && !compact
      ? { type: "col", props: { gap: 0 }, children: rows.map(row) }
      : row(rows.flat());
  } catch {
    return null;
  }
}
