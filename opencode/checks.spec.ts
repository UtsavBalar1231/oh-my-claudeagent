import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { backgroundRuns, recordCheck, type ShellRun, shellEnd } from "./checks.ts"

const roots: string[] = []

afterEach(() => {
  delete process.env.OMCA_DISABLED_HOOKS
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function checkout(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omca-checks-")))
  roots.push(root)
  return root
}

const ledger = (root: string) => join(root, ".omca", "evidence", "verification-evidence.json")
const entries = (root: string): Record<string, unknown>[] => existsSync(ledger(root)) ? JSON.parse(readFileSync(ledger(root), "utf8")).entries : []
const run = (fields: Partial<ShellRun> = {}): ShellRun => ({ sessionID: "ses_a", messageID: "msg_1", callID: "call_1", agent: "omca-executor", command: "bun test", exitCode: 0, output: "12 pass\n", ...fields })

describe("recordCheck", () => {
  test("a passing run logs its type, command, exit code, output tail, agent and provenance", async () => {
    const root = checkout()
    expect(await recordCheck(root, run(), new Date("2026-12-12T10:00:00.123Z"))).toBe(true)
    expect(entries(root)).toEqual([expect.objectContaining({
      type: "test",
      command: "bun test",
      exit_code: 0,
      output_snippet: "12 pass",
      timestamp: "2026-12-12T10:00:00Z",
      verified_by: "omca-executor",
      origin: "observed",
      provenance: { adapter: "opencode", session_id: "ses_a", message_id: "msg_1", call_id: "call_1" },
    })])
  })

  test("a failing run logs its exit code, and a typecheck is a build", async () => {
    const root = checkout()
    await recordCheck(root, run({ command: "just lint", exitCode: 2, callID: "call_lint" }))
    await recordCheck(root, run({ command: "tsc --noEmit", exitCode: 1, callID: "call_tsc" }))
    expect(entries(root).map(({ type, exit_code }) => [type, exit_code])).toEqual([["lint", 2], ["build", 1]])
  })

  test("the same call is logged once, and the repeat reports that it wrote nothing", async () => {
    const root = checkout()
    expect(await recordCheck(root, run())).toBe(true)
    expect(await recordCheck(root, run())).toBe(false)
    expect(entries(root)).toHaveLength(1)
  })

  test("an && chain is typed by its last runner", async () => {
    const root = checkout()
    await recordCheck(root, run({ command: "just lint && just test" }))
    expect(entries(root)).toEqual([expect.objectContaining({ type: "test", command: "just lint && just test" })])
  })

  test("secrets in the output are masked before they reach the ledger", async () => {
    const root = checkout()
    await recordCheck(root, run({ output: "postgres://admin:hunter2pass@db.example.com/app\n3 pass" }))
    expect(entries(root)[0]?.output_snippet).toBe("postgres://admin:<masked>@db.example.com/app\n3 pass")
  })

  test("a ledger over its cap is rotated before the run is appended", async () => {
    const root = checkout()
    const old = Array.from({ length: 1001 }, (_, index) => ({ type: "test", command: `run ${index}`, exit_code: 0, output_snippet: "", timestamp: "2026-10-02T12:00:00Z" }))
    mkdirSync(join(root, ".omca", "evidence"), { recursive: true })
    writeFileSync(ledger(root), JSON.stringify({ version: 1, entries: old }))
    expect(await recordCheck(root, run(), new Date("2026-12-12T10:00:00Z"))).toBe(true)
    expect(entries(root)).toHaveLength(501)
    expect(entries(root).at(-1)).toMatchObject({ command: "bun test" })
    const archive = JSON.parse(readFileSync(join(root, ".omca", "evidence", "verification-evidence.202612.json"), "utf8"))
    expect(archive.entries).toHaveLength(501)
  })

  test("a symlinked evidence directory is refused and nothing is written through it", async () => {
    const root = checkout()
    const elsewhere = checkout()
    mkdirSync(join(root, ".omca"), { recursive: true })
    symlinkSync(elsewhere, join(root, ".omca", "evidence"))
    await expect(recordCheck(root, run())).rejects.toThrow("OMCA paths must not contain symlinks")
    expect(readdirSync(elsewhere)).toEqual([])
  })

  test.each([
    ["a run still in the background", { exitCode: null }],
    ["a check piped into tail, whose exit code is tail's", { command: "bun test | tail -5", output: "3 pass\n1 fail" }],
    ["a check in a list", { command: 'bun test >/dev/null 2>&1; echo "exit=$?"' }],
    ["a check sent to the background by the shell", { command: "bun test > out.log 2>&1 &" }],
    ["a version check", { command: "bun test --version" }],
    ["a quoted mention of a runner", { command: 'echo "npm test"' }],
    ["a command that is no check", { command: "ls" }],
    ["a run by the plan agent", { agent: "plan" }],
  ])("%s writes nothing", async (_name, fields) => {
    const root = checkout()
    expect(await recordCheck(root, run(fields))).toBe(false)
    expect(existsSync(join(root, ".omca"))).toBe(false)
  })

  test("verification-recorder in OMCA_DISABLED_HOOKS writes nothing", async () => {
    const root = checkout()
    process.env.OMCA_DISABLED_HOOKS = "verification-recorder"
    expect(await recordCheck(root, run())).toBe(false)
    expect(entries(root)).toEqual([])
  })
})

describe("shellEnd", () => {
  const item = (metadata: Record<string, unknown>, text = '<background-result kind="shell" id="shl_1" state="completed" command="bun test">\n1 pass\nExit code: 0\n</background-result>') =>
    ({ type: "synthetic", payload: { text, metadata } })

  test("a finished background shell run gives its id, exit code and the output inside the notice", () => {
    expect(shellEnd(item({ source: "shell", shellID: "shl_1", state: "completed", exit: 0 }))).toEqual({ shellID: "shl_1", exitCode: 0, output: "1 pass\nExit code: 0" })
  })

  test("a command with a redirect leaves nothing of the opening tag in the output", () => {
    const text = '<background-result kind="shell" id="shl_1" state="completed" command="bun test > out.log">\n1 pass\n</background-result>'
    expect(shellEnd(item({ source: "shell", shellID: "shl_1", state: "completed", exit: 0 }, text))?.output).toBe("1 pass")
  })

  test("a run cancelled, failed or ended without an exit code, another notice and a user item give nothing", () => {
    expect(shellEnd(item({ source: "shell", shellID: "shl_1", state: "cancelled" }))).toBeNull()
    expect(shellEnd(item({ source: "shell", shellID: "shl_1", state: "error", exit: 1 }))).toBeNull()
    expect(shellEnd(item({ source: "shell", shellID: "shl_1", state: "completed" }))).toBeNull()
    expect(shellEnd(item({ source: "subagent", shellID: "shl_1", state: "completed", exit: 0 }))).toBeNull()
    expect(shellEnd({ type: "user", payload: { text: "hi" } })).toBeNull()
  })
})

describe("backgroundRuns", () => {
  const start = (callID: string) => ({ sessionID: "ses_1", messageID: "msg_1", callID, agent: "omca", command: "bun test" })

  test("a start and its end pair in either order, once", async () => {
    const recorded: ShellRun[] = []
    const runs = backgroundRuns(async (run) => { recorded.push(run); return true })
    expect(runs.started("shl_1", start("call_1"))).toBeUndefined()
    expect(await runs.ended("shl_1", { exitCode: 1, output: "1 fail" })).toBe(true)
    expect(runs.ended("shl_2", { exitCode: 0, output: "2 pass" })).toBeUndefined()
    expect(await runs.started("shl_2", start("call_2"))).toBe(true)
    expect(runs.ended("shl_1", { exitCode: 1, output: "again" })).toBeUndefined()
    expect(recorded).toEqual([{ ...start("call_1"), exitCode: 1, output: "1 fail" }, { ...start("call_2"), exitCode: 0, output: "2 pass" }])
  })

  test("each side keeps its newest 64 entries", async () => {
    const recorded: string[] = []
    const runs = backgroundRuns(async (run) => { recorded.push(run.callID); return true })
    for (let n = 0; n < 65; n += 1) runs.started(`shl_${n}`, start(`call_${n}`))
    expect(runs.ended("shl_0", { exitCode: 0, output: "" })).toBeUndefined()
    await runs.ended("shl_64", { exitCode: 0, output: "" })
    expect(recorded).toEqual(["call_64"])
  })
})
