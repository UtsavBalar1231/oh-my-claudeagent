import { mkdirSync, renameSync, rmSync, mkdtempSync, writeFileSync, existsSync, copyFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { version } from "../package.json";

const name = "oh-my-codex-agent";
const schema = "https://agent-plugins.org/schemas/1.0.0/";
const description = "Plan, run and verify checkout-local tasks with OMCA.";
const source = resolve(import.meta.dir, "..");
const skills = ["route", "setup", "plan", "start-work", "handoff", "review"];
export async function buildCodex(dest: string, local = false): Promise<void> {
  if (existsSync(dest)) throw new Error("Choose a new output directory");
  mkdirSync(dirname(dest), { recursive: true });
  const stage = mkdtempSync(join(dirname(dest), ".omca-build-"));
  try {
    const plugin = join(stage, "plugins", name);
    function write(path: string, data: unknown): void {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data, null, 2) + "\n");
    }
    write(join(stage, ".agents/plugins/marketplace.json"), {
      name: local ? "omca-local" : "omca", plugins: [{ name, source: { source: "local", path: "./plugins/" + name },
        policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" }, category: "Productivity" }],
    });
    const identity = { name, version, description };
    const ui = { displayName: "Oh-My-Codex-Agent", shortDescription: description };
    const hooks = "./hooks/hooks.json";
    // Older app servers discover portable skills but skip portable plugin hooks.
    if (local) {
      write(join(plugin, ".codex-plugin/plugin.json"), {
        ...identity, hooks, skills: "./skills/", mcpServers: "./mcp.json", interface: ui,
      });
      write(join(plugin, "mcp.json"), { mcpServers: {
        omca_codex: { command: "bun", cwd: ".", args: ["./runtime/server.js"] },
      } });
    } else {
      write(join(plugin, "plugin.json"), {
        $schema: schema + "plugin.schema.json", ...identity,
        extensions: { "com.openai": { hooks, onboardingSkill: "./skills/setup/SKILL.md", interface: ui } },
      });
      write(join(plugin, "mcp.json"), { $schema: schema + "mcp.schema.json",
        mcpServers: { omca_codex: { type: "stdio", command: "bun", args: ["${PLUGIN_ROOT}/runtime/server.js"] } } });
    }
    const events = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "SubagentStart", "SubagentStop", "Interrupt", "Stop"];
    write(join(plugin, "hooks/hooks.json"), { hooks: Object.fromEntries(events.map((event) =>
      [event, [{ hooks: [{ type: "command", command: 'bun "${PLUGIN_ROOT}/runtime/hook.js"', timeout: event === "Interrupt" ? 3 : 5 }] }]])) });
    for (const skill of skills) {
      const dir = join(plugin, "skills", skill);
      write(join(dir, "agents/openai.yaml"), `policy:\n  allow_implicit_invocation: ${skill === "route"}\n`);
      copyFileSync(join(source, "servers", "codex", skill + ".md"), join(dir, "SKILL.md"));
    }
    for (const [role, description, instructions] of [
      ["explorer", "Trace behavior through the checkout", "Find the relevant instructions, callers and tests. Return paths and evidence. Do not edit files or delegate."],
      ["reviewer", "Check a proposed change against the request", "Read the full diff and trace contract changes. Report confirmed defects with file locations, unverified assumptions and missing checks. Do not edit files or delegate."],
    ]) {
      write(join(plugin, "roles", "omca-" + role + ".toml"), [
        'name = "omca-' + role + '"', "description = " + JSON.stringify(description),
        'sandbox_mode = "read-only"', "developer_instructions = " + JSON.stringify(instructions), "",
      ].join("\n"));
    }
    copyFileSync(join(source, "LICENSE"), join(plugin, "LICENSE"));
    const result = await Bun.build({ entrypoints: ["server", "hook", "run"].map((id) => join(source, "servers", "codex", id + ".ts")),
      outdir: join(plugin, "runtime"), target: "bun" });
    if (!result.success) throw new AggregateError(result.logs, "Codex build failed");
    renameSync(stage, dest);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  if (!Bun.argv[2]) throw new Error("Expected a marketplace destination");
  await buildCodex(resolve(Bun.argv[2]), Bun.argv[3] === "--local");
}
