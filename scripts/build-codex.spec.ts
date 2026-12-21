import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCodex } from "./build-codex.ts";

test("the native distribution is repeatable, self-contained and never replaces an existing directory", async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "omca native ")));
  try {
    const first = join(dir, "one");
    const second = join(dir, "two");
    await buildCodex(first);
    await buildCodex(second);
    await expect(buildCodex(first)).rejects.toThrow("new output");
    const files = (root: string) => readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name).slice(root.length + 1)).sort();
    expect(files(first)).toEqual(files(second));
    for (const file of files(first)) {
      expect(readFileSync(join(first, file)).equals(readFileSync(join(second, file)))).toBe(true);
      expect(file).not.toMatch(/\.claude-plugin|node_modules|\.spec\.ts$/);
    }
    const plugin = join(first, "plugins/oh-my-codex-agent");
    expect(files(first).some((name) => name.endsWith("panel.js"))).toBe(false);
    for (const name of ["plan", "start-work"]) {
      expect(readFileSync(join(plugin, "skills", name, "agents/openai.yaml"), "utf8")).toContain("allow_implicit_invocation: false");
    }
    const local = join(dir, "local");
    await buildCodex(local, true);
    const native = join(local, "plugins/oh-my-codex-agent");
    expect(JSON.parse(readFileSync(join(local, ".agents/plugins/marketplace.json"), "utf8")).name).toBe("omca-local");
    expect(JSON.parse(readFileSync(join(native, ".codex-plugin/plugin.json"), "utf8")).hooks).toBe("./hooks/hooks.json");
    expect(readFileSync(join(native, "skills/route/agents/openai.yaml"), "utf8")).toContain("allow_implicit_invocation: true");
    const prompt = Bun.spawnSync([process.execPath, join(native, "runtime/hook.js")], {
      cwd: dir, env: { ...process.env, OMCA_DISABLED_HOOKS: "" },
      stdin: Buffer.from(JSON.stringify({ cwd: dir, session_id: "fixture", hook_event_name: "UserPromptSubmit", prompt: "Review this plan" })),
    });
    expect(prompt.exitCode).toBe(0);
    expect(JSON.parse(prompt.stdout.toString()).hookSpecificOutput.additionalContext).toContain(JSON.stringify(join(native, "skills/review/SKILL.md")));
    const hook = Bun.spawnSync([process.execPath, join(plugin, "runtime/hook.js")], {
      cwd: dir, env: { ...process.env, OMCA_DISABLED_HOOKS: "" },
      stdin: Buffer.from(JSON.stringify({ cwd: dir, session_id: "fixture", hook_event_name: "SessionStart" })),
    });
    expect(hook.exitCode).toBe(0);
    expect(JSON.parse(hook.stdout.toString()).hookSpecificOutput.additionalContext).toContain("OMCA idle");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
