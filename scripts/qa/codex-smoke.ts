import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCodex } from "../build-codex.ts";

const local = Bun.argv.includes("--local");
const id = local ? "oh-my-codex-agent@omca-local" : "oh-my-codex-agent@omca";
const base = mkdtempSync(join(tmpdir(), "omca-codex-smoke-"));
const home = join(base, "home");
const cwd = join(base, "work");
const marketplace = join(base, "marketplace");
const env = { ...process.env, CODEX_HOME: home };
async function run(argv: string[], expected: string): Promise<void> {
  const child = Bun.spawn(argv, { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 30000 });
  const [code, out, err] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()]);
  if (code !== 0 || !out.includes(expected)) throw new Error(argv[0] + " failed " + code + "\n" + (out + err).slice(-1800));
}
async function checkInventory(): Promise<void> {
  const child = spawn("codex", ["app-server"], { cwd, env, stdio: ["pipe", "pipe", "ignore"], timeout: 15000 });
  const lines = createInterface({ input: child.stdout });
  const iterator = lines[Symbol.asyncIterator]();
  async function request(id: number, method: string, params: object) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, id, params }) + "\n");
    for (;;) {
      const next = await iterator.next();
      if (next.done) throw new Error("App server exited during " + method);
      const reply = JSON.parse(next.value);
      if (reply.id !== id) continue;
      if (reply.error) throw new Error(method + ": " + reply.error.message);
      return reply.result;
    }
  }
  try {
    await request(1, "initialize", { clientInfo: { name: "omca_fixture", version: "1" }, capabilities: { experimentalApi: true } });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "initialized" }) + "\n");
    const skills = (await request(2, "skills/list", { cwds: [cwd] })).data[0];
    const hooks = (await request(3, "hooks/list", { cwds: [cwd] })).data[0];
    if (hooks.warnings?.some((w: string) => w.includes("oh-my-codex-agent"))) throw new Error(hooks.warnings.join("\n"));
    if (skills.errors.length || hooks.errors.length) throw new Error("Skills or hooks failed to load");
    for (const skill of ["route", "plan", "start-work", "review", "handoff", "setup"]) {
      if (!skills.skills.some((s: { name: string }) => s.name === "oh-my-codex-agent:" + skill)) throw new Error("Missing skill " + skill);
    }
    for (const event of ["sessionStart", "userPromptSubmit", "preToolUse", "postToolUse", "subagentStart", "subagentStop", "interrupt", "stop"]) {
      if (!hooks.hooks.some((h: { key: string; eventName: string }) => h.key.startsWith(id + ":") && h.eventName === event)) {
        throw new Error("Missing hook " + event);
      }
    }
  } finally {
    lines.close();
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = new Promise<void>((resolve) => child.once("close", () => resolve()));
      child.kill();
      await stopped;
    }
  }
}

let count = 0;
let discovered = false;
let called = false;
const mock = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  async fetch(req) {
    if (!new URL(req.url).pathname.endsWith("/responses")) return new Response(null, { status: 404 });
    const body = await req.text();
    called ||= body.includes("OMCA idle");
    discovered ||= body.includes("omca_status") || body.includes("omca_codex");
    count++;
    const response = { id: "resp_smoke", object: "response", model: "gpt-5", status: "completed" };
    const item = count === 1 ? { id: "fc_smoke", call_id: "call_smoke", type: "function_call", namespace: "mcp__omca_codex",
      name: "omca_status", arguments: JSON.stringify({ root: cwd }), status: "completed" } : { id: "msg_smoke", type: "message", role: "assistant", status: "completed",
      content: [{ type: "output_text", text: "OMCA_SMOKE_OK", annotations: [] }] };
    const events = [
      { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
      { type: "response.output_item.added", output_index: 0, item: { ...item, content: [], status: "in_progress" } },
      { type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: "OMCA_SMOKE_OK" },
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: { ...response, output: [item] } },
    ];
    return new Response(events.filter((e) => count !== 1 || e.type !== "response.output_text.delta").map((e) => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n").join(""),
      { headers: { "Content-Type": "text/event-stream" } });
  },
});
try {
  mkdirSync(home);
  mkdirSync(cwd);
  await buildCodex(marketplace, local);
  writeFileSync(join(home, "config.toml"), `model = "gpt-5"
model_provider = "fixture"
[model_providers.fixture]
name = "Fixture"
base_url = "http://127.0.0.1:${mock.port}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
`);
  await run(["git", "init", "-q"], "");
  await run(["codex", "plugin", "marketplace", "add", marketplace], "omca");
  await run(["codex", "plugin", "add", id], "oh-my-codex-agent");
  await run(["codex", "plugin", "list"], "installed, enabled");
  await run(["codex", "mcp", "list"], "omca_codex");
  await checkInventory();
  await run(["codex", "exec", "--ephemeral", "--json", "--sandbox", "read-only", "Return the fixture message."], "OMCA_SMOKE_OK");
  if (count !== 2 || !called || !discovered) throw new Error("Mock did not observe OMCA discovery");
  console.log("Codex marketplace, skill and hook inventory, MCP call and mock turn passed");
} finally {
  mock.stop(true);
  rmSync(base, { recursive: true, force: true });
}
