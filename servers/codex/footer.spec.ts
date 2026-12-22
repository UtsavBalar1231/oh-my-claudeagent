import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRecord } from "../../src/core/tool-input.ts";
import { footer } from "./footer.ts";
import { command } from "./commands.ts";
import { owner } from "./state.ts";
import { until } from "../../tests/fixtures/until.ts";
import { statusLimit } from "./footer-git.ts";

statusLimit.ms = 60_000;

const roots: string[] = [];
const compact = process.env.OMCA_COMPACT;
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (compact === undefined) delete process.env.OMCA_COMPACT;
  else process.env.OMCA_COMPACT = compact;
});

function repo() {
  delete process.env.OMCA_COMPACT;
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "omca-footer-")));
  roots.push(root);
  function git(...args: string[]) {
    const proc = Bun.spawnSync(["git", ...args], { cwd: root });
    if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
  }
  git("init", "-q", "-b", "main");
  return { root, git };
}

function render(cwd: string, items: string[]) {
  return footer({ "com.openai/codex-statusline-state": {
    app: { ui_extensions_version: 1, cli_version: "0.179.0", display_mode: "raw" },
    config: { statusline_items: items, profile: "lab" },
    account: { workspace: { headline: "News" }, rate_limits: [{ limit_id: "codex",
      primary_limit: { window_minutes: 10080, used_percent: 20 }, secondary_limit: { window_minutes: 300, used_percent: 88 } }] },
    thread: {
      id: "sample", name: "Project report", workspace: { cwd }, agent: { state: "working" },
      model: { display_name: "Example", reasoning_level: "high", service_tier: "fast", provider: "mock" },
      permissions: { display_name: "Read only" }, approval: { policy: "on-request" },
      usage: { context: { used_percentage: 9, context_window_size: 100000 },
        total: { total_input_tokens: 500, cache_read_input_tokens: 200, output_tokens: 40 },
        cost: { total_credits: 1.25, total_cost_usd: 0.07 } },
    },
  } });
}

function label(node: unknown): string {
  if (typeof node === "string") return node;
  if (!isRecord(node) || !Array.isArray(node.children)) return "";
  return node.children.map(label).join(" ");
}

test.serial("a running task adds a row without dropping the selected fields or flipping remaining percentages", async () => {
  const { root } = repo();
  const cwd = join(root, "subdir");
  mkdirSync(cwd);
  const items = ["model-with-reasoning", "current-dir", "permissions", "context-remaining",
    "five-hour-limit", "weekly-limit", "task-progress"];
  const idle = render(cwd, items);
  const o = owner(root, "sample", "sample");
  await command(o, ["start", "run", "Audit the changes"]);
  await command(o, ["begin", "1"]);
  const running = render(cwd, items);
  expect(running?.children.slice(1)).toEqual(idle?.children);
  expect(label(running?.children[0])).toContain("#1 Audit the changes");
  expect(label(running)).toMatch(/Example high fast.*subdir.*Read only.*91% left.*5h.*12% left.*7d.*80% left/);
  expect(label(running)).not.toContain("credits");
  expect(label(running)).not.toContain("Project report");
});

test.serial("honors selection order, removes duplicates and handles missing fields in compact mode", () => {
  const { root } = repo();
  process.env.OMCA_COMPACT = "1";
  const line = render(root, ["thread-name", "model", "model", "run-state", "unknown", "approval-mode",
    "used-tokens", "total-output-tokens", "total-input-tokens", "context-used", "thread-credits",
    "estimated-thread-cost", "raw-output", "profile", "provider", "codex-version", "workspace-headline"]);
  expect(line?.type).toBe("row");
  expect(label(line)).toMatch(/Project report.*Example working Approval on-request 340 used 40 out 500 in Ctx 9% used 1.25 credits \$0.07 Raw output lab mock 0.179.0 News/);
  expect(label(line).match(/Example/g)).toHaveLength(1);
  expect(label(line)).not.toContain("Read only");
  expect(render(root, [])).toBeNull();
});

test.serial("branch changes compare committed work with the default branch and exclude local edits", async () => {
  const { root, git } = repo();
  const commit = () => git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture");
  const file = join(root, "file.txt");
  writeFileSync(file, "first\n");
  git("add", "file.txt");
  commit();
  git("checkout", "-qb", "feature");
  writeFileSync(file, "first\nsecond\n");
  git("add", "file.txt");
  commit();
  writeFileSync(file, "first\nsecond\nthird\n");
  const display = () => label(render(root, ["git-branch", "branch-changes"]));
  await until("the branch's change counts", () => display().includes("+1 -0"), display);
  expect(display()).toContain("feature ~1 +1 -0");
});

test.serial("unavailable run state leaves workspace and usage fields visible", () => {
  const { root } = repo();
  const state = join(root, ".omca/state/codex");
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "sample.json"), "{");
  const line = render(root, ["model", "project-name", "context-window-size", "weekly-limit"]);
  expect(label(line)).toMatch(/OMCA state unavailable.*Example.*omca-footer-.*100k window.*7d.*80% left/);
});

test.serial("unknown items and absent usage data do not invent a budget or task", () => {
  const { root } = repo();
  const line = footer({ "com.openai/codex-statusline-state": {
    account: { rate_limits: [{ limit_id: "other", primary_limit: { window_minutes: 300, used_percent: 90 } }] },
    config: { statusline_items: ["future-item", "model", "context-remaining", "five-hour-limit", "weekly-limit", "task-progress"] },
    thread: { id: "sample", model: { display_name: "Example" }, workspace: { cwd: root } },
  } });
  expect(line?.type).toBe("row");
  expect(label(line)).toEndWith("Example");
  expect(label(line)).not.toMatch(/%|OMCA|used|left/);
});
