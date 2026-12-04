import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { type Agent, installPackage, isolatedEnv, type Listing, opencodeBin, packageFixture, removeDir, scratchDir, type Server, startServer, startStubProvider, until, writeConfig } from "./harness.ts"

const tmux = Bun.which("tmux")
if (process.env.CI === "true" && process.env.RUNNER_OS === "Linux" && (!tmux || !opencodeBin)) throw new Error("Linux CI requires OpenCode and tmux; terminal coverage must not silently skip")
let fixture: { root: string; ws: string; server: Server; sessionID: string; socket: string; stopProvider: () => Promise<void>; stopPackage: () => Promise<void> } | undefined
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`

function writeTask(id: string, subject: string, metadata: Record<string, unknown> = {}, status = "pending"): void {
  if (!fixture) throw new Error("Terminal fixture is not ready")
  const dir = join(fixture.ws, ".omca", "state", "tasks")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({ id, subject, description: "", activeForm: "", status, owner: "", blocks: [], blockedBy: [], metadata: { run: "work", ...metadata } }))
}

function terminal(...args: string[]): string {
  if (!fixture || !tmux) throw new Error("Terminal fixture is not ready")
  const result = Bun.spawnSync([tmux, "-L", fixture.socket, ...args], { env: { ...fixture.server.env, TERM: "xterm-256color", OMCA_GLYPHS: "unicode" }, stdin: "ignore", stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
  return result.stdout.toString()
}

describe.skipIf(!opencodeBin || !tmux || process.platform === "win32")("native OpenCode terminal panel", () => {
  beforeAll(async () => {
    const root = scratchDir("tui")
    const ws = join(root, "ws")
    const provider = await startStubProvider(root)
    const plugin = packageFixture(join(root, "plugin"))
    writeConfig(ws, {
      model: "stub/scripted",
      providers: {
        stub: {
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL: `http://127.0.0.1:${provider.port}/v1`, apiKey: "stub" },
          models: { scripted: { capabilities: { tools: true, input: ["text"], output: ["text"] }, limit: { context: 200000, output: 32000 } } },
        },
      },
      plugins: [plugin.spec],
    })
    // Installing the package pulls its peer dependencies from npm, which takes far longer than
    // registration when npm's cache is cold, so it finishes before the registration wait starts.
    await installPackage(plugin.spec, isolatedEnv(root, ws), ws)
    const server = await startServer(root, ws)
    fixture = { root, ws, server, sessionID: "", socket: `omca-tui-${crypto.randomUUID()}`, stopProvider: provider.stop, stopPackage: plugin.stop }
    await until("OMCA primary registered", 20_000, async () => (await server.api<Listing<Agent>>("GET", "/api/agent", ws)).body?.data?.some((agent) => agent.id === "omca"), () => server.log().split("\n").filter((line) => /failed|WARN|ERROR/.test(line)).slice(-3).join("\n"))
    const created = await server.api<{ data?: { id: string } }>("POST", "/api/session", ws, { title: "OMCA terminal inspection", agent: "omca", location: { directory: ws } })
    if (!created.body?.data?.id) throw new Error(created.text)
    fixture.sessionID = created.body.data.id
    writeTask("1", "First task")
    writeTask("2", "Second task")
    writeTask("3", "Stuck task", { blocked: "no access" })
    const seeded = await server.api("POST", `/api/session/${fixture.sessionID}/prompt`, ws, { text: "OMCA-TUI-FIXTURE: Reply briefly without tools." })
    if (seeded.status >= 400) throw new Error(seeded.text)
    const configDir = join(root, "config", "opencode")
    mkdirSync(configDir, { recursive: true })
    writeFileSync(join(configDir, "cli.json"), JSON.stringify({ theme: { name: "lucent-orng", mode: "dark" }, animations: false, tabs: { mode: "off" } }))
  }, 120_000)

  afterAll(async () => {
    if (!fixture) return
    if (tmux) Bun.spawnSync([tmux, "-L", fixture.socket, "kill-server"], { env: fixture.server.env, stdin: "ignore", stdout: "ignore", stderr: "ignore" })
    await fixture.server.stop()
    await fixture.stopProvider()
    await fixture.stopPackage()
    await removeDir(fixture.root)
  }, 120_000)

  test("loads the packaged TUI, opens its panel and keeps narrow/wide layouts usable", async () => {
    if (!fixture || !opencodeBin) throw new Error("Fixture missing")
    const command = [opencodeBin, "--server", fixture.server.base, "--session", fixture.sessionID, fixture.ws].map(quote).join(" ")
    terminal("new-session", "-d", "-s", "omca", "-x", "80", "-y", "32", command)
    const capture = () => terminal("capture-pane", "-p", "-t", "omca")
    const send = (...keys: string[]) => terminal("send-keys", "-t", "omca", ...keys)
    await until("native session transcript displayed", 30_000, async () => capture().includes("OMCA-TUI-FIXTURE"), capture)
    const diagnostics = () => {
      const log = join(fixture!.root, "data", "opencode", "log", "opencode.log")
      const failures = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => /WARN|ERROR|failed.*plugin/i.test(line)).slice(-5) : []
      const serverFailures = fixture!.server.log().split("\n").filter((line) => /WARN|ERROR|failed.*plugin/i.test(line)).slice(-5)
      return `Client: ${failures.join("\n") || "No plugin warning logged"}\nServer: ${serverFailures.join("\n") || "No plugin warning logged"}\n${capture()}`
    }
    const openPanel = async () => {
      send("-l", "/omca")
      await until("slash completion listed", 10_000, async () => capture().includes("Open OMCA overview"), capture)
      // One Enter picks the completion and the next submits it, and a key can land while the popup redraws.
      let lastEnter = 0
      await until("OMCA panel displayed", 20_000, async () => {
        if (capture().includes("1 Tasks  2 Agents")) return true
        if (Date.now() - lastEnter >= 1_000) {
          send("Enter")
          lastEnter = Date.now()
        }
        return false
      }, capture)
    }
    try {
      await openPanel()
    } catch (error) {
      console.error(diagnostics())
      throw error
    }
    await until("Tasks tab", 5_000, async () => capture().includes("0/3 done · 1 blocked"), capture)
    const tasks = capture()
    for (const text of ["OMCA · work", "│ Next #1 First task", "Ready 2", "○ #1 First task", "○ #2 Second task", "Blocked 1", "⊗ #3 Stuck task", "no access", "escape close", "enter open", "↑↓ move", "1-5 tabs"]) expect(tasks).toContain(text)
    expect(tasks).not.toContain("Native server-authored verification")
    expect(tasks).not.toContain("fullscreen")
    expect(tasks).not.toContain("Overview")
    for (const [width, hint] of [[120, "↑↓ move  r refresh\n"], [200, "r refresh  f fullscreen  escape close  1-5 tabs"]] as const) {
      terminal("resize-window", "-t", "omca", "-x", String(width), "-y", "32")
      await until(`OMCA panel docked at ${width} columns`, 5_000, async () => capture().includes(hint), capture)
      expect(capture()).toContain("ctrl+x ← focus prompt")
      expect(capture()).toContain("0/3 done · 1 blocked")
    }
    send("Enter")
    await until("task detail dialog", 5_000, async () => capture().includes("Task #1"), capture)
    expect(capture()).toContain("Status: pending")
    send("Escape")
    await until("dialog closed, panel kept", 5_000, async () => !capture().includes("Task #1") && capture().includes("0/3 done"), capture)
    send("j")
    send("Enter")
    await until("the cursor moved to the next task", 5_000, async () => capture().includes("Task #2"), capture)
    send("Escape")
    await until("second dialog closed", 5_000, async () => !capture().includes("Task #2"), capture)
    send("2")
    await until("Agents tab", 5_000, async () => capture().includes("Sessions · 0 working"), capture)
    expect(capture()).toContain("OMCA: OMCA terminal inspection")
    expect(capture()).toContain("Idle")
    send("3")
    await until("Evidence tab", 5_000, async () => capture().includes("Recorded checks · no final verification"), capture)
    send("5")
    await until("Doctor tab", 5_000, async () => capture().includes("Server health · no runtime errors"), capture)
    expect(capture()).toContain("Platform limits")
    terminal("resize-window", "-t", "omca", "-x", "80", "-y", "32")
    send("Escape")
    await until("panel closed", 5_000, async () => !capture().includes("Server health"), capture)
    // The run was written to the list, not taken on by this session, so its footer counts nothing until the session's own task call.
    expect(capture()).not.toContain("OMCA 0/3")
    const paused = await fixture.server.api("POST", `/api/session/${fixture.sessionID}/prompt`, fixture.ws, { text: "OMCA-SCENARIO:task-first-done\nPause here." })
    expect(paused.status, paused.text).toBeLessThan(400)
    await until("footer reflects the changed list and the held continuation with the panel closed", 20_000, async () => capture().includes("OMCA 1/3 ⊗ 1 paused"), capture)
    await openPanel()
    expect(capture()).not.toContain("Server health")
    await until("/omca without an argument reopens on Tasks with the paused continuation line", 5_000, async () => capture().includes("Paused: your last message asked to pause. Send a message to resume."), capture)
    expect(capture()).toContain("1/3 done · 1 blocked")
    expect(fixture.server.log()).not.toContain("failed to load plugin")
  }, 120_000)
})
