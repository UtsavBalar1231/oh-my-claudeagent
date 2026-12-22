import { afterAll, beforeAll, describe, test } from "bun:test"
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { MAX_STALLS } from "../continuation.ts"
import { commit, countLines, git, type Listing, opencodeBin, removeDir, scratchDir, type Server, snapshot, startServer, startStubProvider, until, writeConfig } from "./harness.ts"

type Message = { role?: string; content?: unknown }
type Request = { model?: string; reasoning_effort?: string; messages?: Message[]; tools?: { function: { name: string } }[] }
type Named = { name?: string; parentID?: string | null; status?: { status?: string } }
type Fixture = { root: string; ws: string; server: Server; stopProvider: () => Promise<void>; stubLog: string; baseline: number }

let EXPLORER: string
let EXECUTOR: string
let EVIDENCE: string
let HANDOFF: string
const COORDINATOR_RULE = "Coordinate work through OpenCode's native subagent tool."
const OPENCODE_PROMPT = "You are an AI agent running in OpenCode, a coding agent harness."
const VISIBLE_OMCA_TOOLS = [
  "omca_ast_dump_tree", "omca_ast_find_rule", "omca_ast_replace", "omca_ast_search", "omca_ast_test_rule",
  "omca_evidence_log", "omca_evidence_read", "omca_file_read",
  "omca_notepad_compact", "omca_notepad_list", "omca_notepad_read", "omca_notepad_write",
  "omca_task_get", "omca_task_list",
]
let fixture: Fixture | undefined

function need(): Fixture {
  if (!fixture) throw new Error("the OpenCode server did not start")
  return fixture
}

function text(content: unknown): string {
  if (typeof content === "string") return content
  if (Array.isArray(content)) return content.map((part) => (part as { text?: string } | null)?.text).filter((part) => part !== undefined).join("\n")
  return ""
}

function allRequests(): Request[] {
  const raw = readFileSync(need().stubLog, "utf8")
  return raw.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Request)
}

const requests = () => allRequests().slice(need().baseline)

type Scenario = { start: number; end: number; headBefore: string }
const scenarios = new Map<string, Promise<Scenario>>()

const system = (request: Request) =>
  (request.messages ?? [])
    .filter((message) => message.role === "system")
    .map((message) => text(message.content))
    .join("\n")
const worker = (request: Request) => system(request).includes(EXPLORER) || system(request).includes(EXECUTOR)

const lastIsTool = (request: Request) => request.messages?.at(-1)?.role === "tool"
const lastText = (request: Request) => text(request.messages?.at(-1)?.content)
const toolNames = (request: Request) => (request.tools ?? []).map((tool) => tool.function.name)
const during = ({ start, end }: Scenario) => requests().slice(start, end)
const toolResults = (scenario: Scenario) => during(scenario).filter(lastIsTool).map(lastText).join("\n")

function diagnostics(): string {
  const log = need().server.log()
  const summary = requests().map((request, i) => {
    const names = toolNames(request)
    return `#${i} ${request.messages?.at(-1)?.role} tools=${names.length} evidence_log=${names.includes("omca_evidence_log")} explorer=${system(request).includes(EXPLORER)}${names.includes("omca_evidence_log") ? "" : ` [${names.join(",")}]`}`
  })
  const counts = `plugin loads=${countLines(log, "loading plugin")}, mcp connects=${countLines(log, "mcp connected")}`
  return `${counts}\n${summary.join("\n")}\nserver log tail:\n${log.split("\n").slice(-20).join("\n")}`
}

function verify(ok: boolean, message: string): void {
  if (!ok) throw new Error(`${message}\n${diagnostics()}`)
}

async function collect(proc: Bun.Subprocess<"ignore", "pipe", "pipe">): Promise<string> {
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  return out + err
}

// Ends a client that hangs, so the test reports its output instead of only running out of time.
const HUNG_MS = 300_000

async function opencode(args: string[]): Promise<string> {
  const { ws, server } = need()
  // `opencode run` reads a piped stdin to EOF, so an inherited open pipe would hang it.
  const proc = Bun.spawn([opencodeBin ?? "opencode", ...args], { cwd: ws, env: server.env, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: HUNG_MS })
  return collect(proc)
}

const run = (scenario: string, agent = "build") => opencode(["run", "--server", need().server.base, "--model", "stub/scripted", "--agent", agent, "--auto", "--format", "json", `OMCA-SCENARIO:${scenario}`])

// Runs a scenario the first time any test asks for it, so a test that reads the requests a scenario produced does not depend on the test that usually runs it coming first.
function ran(name: string): Promise<Scenario> {
  let scenario = scenarios.get(name)
  if (!scenario) {
    const start = requests().length
    const headBefore = git(need().ws, "rev-parse", "HEAD")
    scenario = run(name).then(() => ({ start, end: requests().length, headBefore }))
    scenarios.set(name, scenario)
  }
  return scenario
}

async function ranAll(): Promise<void> {
  for (const name of ["shell-no-verify", "subagent", "skill-load", "explore-write"]) await ran(name)
}

describe.skipIf(!opencodeBin)("opencode model path", () => {
  beforeAll(async () => {
    const root = scratchDir("model-path")
    const provider = await startStubProvider(root)

    const ws = join(root, "ws")
    const plugin = snapshot(join(root, "plugin"))
    const source = await import(join(plugin, "opencode", "lib.ts")) as typeof import("../lib.ts")
    const expected = source.generate(plugin)
    const explorer = expected.agents.find((agent) => agent.id === "omca-explorer")
    const executor = expected.agents.find((agent) => agent.id === "omca-executor")
    const handoff = expected.skills.find((skill) => skill.id === "omca-handoff")
    if (!explorer || !executor || !handoff) throw new Error("Fixture prompt definitions are incomplete")
    EXPLORER = explorer.system.trim()
    EXECUTOR = executor.system.trim()
    EVIDENCE = expected.outputStyle.trim()
    HANDOFF = handoff.content.trim()
    writeConfig(ws, {
      model: "stub/scripted",
      providers: {
        stub: {
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL: `http://127.0.0.1:${provider.port}/v1`, apiKey: "stub" },
          models: {
            scripted: { capabilities: { tools: true, input: ["text"], output: ["text"] }, limit: { context: 200000, output: 32000 } },
            "scripted-sonnet": { capabilities: { tools: true, input: ["text"], output: ["text"] }, limit: { context: 200000, output: 32000 } },
          },
        },
      },
      plugins: [{ package: join(plugin, "opencode"), options: { models: { sonnet: "stub/scripted-sonnet" } } }],
    })
    git(ws, "init", "-q")
    writeFileSync(join(ws, "file.txt"), "one\n")
    git(ws, "add", "file.txt")
    commit(ws, "one")
    writeFileSync(join(ws, "file.txt"), "two\n")
    commit(ws, "two", "-a")
    writeFileSync(join(ws, "omca-wait.ts"), 'while (!(await Bun.file("omca-release").exists())) await Bun.sleep(20)\nconsole.log("OMCA-BACKGROUND-DONE")\n')
    writeFileSync(join(ws, "omca-slow.spec.ts"), 'import { test } from "bun:test"\ntest("slow", async () => { await Bun.sleep(3000); throw new Error("OMCA-SLOW-FAIL") })\n')

    const server = await startServer(root, ws, { OMCA_COMMENT_GATE: "deny" })
    fixture = { root, ws, server, stopProvider: provider.stop, stubLog: provider.requests, baseline: 0 }

    await until("opencode models lists stub/scripted", async () => (await opencode(["models", "--server", server.base])).includes("stub/scripted"), server.last)
    await until(
      "omca tools reach the model",
      async () => {
        await run("warm-up")
        const last = allRequests().filter((request) => (request.tools?.length ?? 0) > 0).at(-1)
        return last !== undefined && toolNames(last).includes("omca_evidence_log")
      },
      server.last,
    )
    need().baseline = allRequests().length
  })

  afterAll(async () => {
    if (!fixture) return
    await fixture.server.stop()
    await fixture.stopProvider()
    await removeDir(fixture.root)
  })

  const head = () => git(need().ws, "rev-parse", "HEAD")

  test("shell-no-verify: the guard denial reaches the model and HEAD stays", async () => {
    const scenario = await ran("shell-no-verify")
    verify(head() === scenario.headBefore, "shell-no-verify: HEAD moved")
    verify(toolResults(scenario).includes("omca guard:"), "shell-no-verify: no omca guard denial reached the model")
  })

  test("subagent: the omca-executor child session sees the guard denial", async () => {
    const { server, ws } = need()
    const scenario = await ran("subagent")
    const sessions = await server.api<Listing<Named>>("GET", "/api/session", ws)
    verify((sessions.body?.data ?? []).some((session) => session.parentID != null), `subagent: no child session: ${sessions.text}`)
    verify(during(scenario).some((request) => system(request).includes(EXECUTOR)), "subagent: no request carried the omca-executor system")
    verify(head() === scenario.headBefore, "subagent: HEAD moved")
    const childResult = during(scenario)
      .filter((request) => lastIsTool(request) && system(request).includes(EXECUTOR))
      .map(lastText)
      .join("\n")
    verify(childResult.includes("omca guard:"), "subagent: no omca guard denial reached the omca-executor child")
  })

  test("context: build requests carry the evidence rule and omca-explorer requests do not", async () => {
    await ranAll()
    verify(
      requests().some((request) => request.tools != null && !system(request).includes(EXPLORER) && system(request).includes(EVIDENCE)),
      `context: no build request contains '${EVIDENCE}'`,
    )
    verify(!requests().some((request) => system(request).includes(EXPLORER) && system(request).includes(EVIDENCE)), `context: the omca-explorer request contains '${EVIDENCE}'`)
  })

  test("tools: build requests expose essential native tools without legacy transport tools", async () => {
    await ranAll()
    const buildTools = requests()
      .filter((request) => (request.tools?.length ?? 0) > 0 && !worker(request))
      .map((request) => toolNames(request).filter((name) => name.startsWith("omca_")).sort())
    verify(buildTools.length > 0, "tools: no build request carried tools")
    for (const names of buildTools) {
      verify(names.includes("omca_evidence_log"), "tools: native evidence tool missing")
      verify(names.includes("omca_task_list"), "tools: native task list tool missing")
      verify(!names.some((name) => ["omca_omca_hook", "omca_agents_migrate", "omca_boulder_write", "omca_boulder_progress", "omca_task_create", "omca_task_update"].includes(name)), "tools: Build was offered a tool it must not have")
    }
  })

  test("instructions: native guidance names registered tools without Claude transport ids", async () => {
    await ranAll()
    const build = requests().filter((request) => (request.tools?.length ?? 0) > 0 && !worker(request)).map(system)
    verify(build.some((text) => text.includes("omca_evidence_log")), "instructions: no build request carried native evidence guidance")
    const named = [...new Set(build.flatMap((text) => [...text.matchAll(/\bomca_[a-z_]+/g)].map((match) => match[0])))]
    const hidden = named.filter((name) => !VISIBLE_OMCA_TOOLS.includes(name))
    verify(hidden.length === 0, `instructions: a build request names ${hidden.join(",")}, which the adapter hides`)
    const claudeIds = requests().flatMap((request) => [...system(request).matchAll(/.{0,80}mcp__plugin_oh-my-claudeagent_omca__.{0,80}/g)].map((match) => match[0]))
    verify(claudeIds.length === 0, `instructions: a request names an omca tool by its Claude Code id: ${[...new Set(claudeIds)].join(" | ")}`)
  })

  test("models: omca-explorer requests go to the sonnet override and build requests to the default", async () => {
    await ranAll()
    const explorer = requests().filter((request) => system(request).includes(EXPLORER))
    verify(explorer.length > 0, "models: no omca-explorer request")
    verify(explorer.every((request) => request.model === "scripted-sonnet"), `models: omca-explorer went to ${explorer.map((request) => request.model).join(",")}`)
    verify(explorer.every((request) => request.reasoning_effort === "medium"), `models: omca-explorer did not run at its declared effort: ${explorer.map((request) => request.reasoning_effort).join(",")}`)
    verify(requests().filter((request) => !worker(request)).every((request) => request.reasoning_effort === undefined), "models: a build request carried an OMCA effort")
    verify(requests().filter((request) => !worker(request)).every((request) => request.model === "scripted"), "models: a build request left the default model")
  })

  test("slop-write: the comment gate denial reaches the model and the file is not written", async () => {
    const scenario = await ran("slop-write")
    verify(toolResults(scenario).includes("omca guard: Blocked: comment slop. Decorative separator comment ("), "slop-write: no comment gate denial reached the model")
    verify(!existsSync(join(need().ws, "slop.sh")), "slop-write: slop.sh was written")
  })

  test("explore-write: omca-explorer has neither file mutators nor an unrestricted shell", async () => {
    const scenario = await ran("explore-write")
    const explorer = during(scenario).filter((request) => system(request).includes(EXPLORER))
    verify(explorer.length > 0, "explore-write: no request carried the omca-explorer system")
    verify(explorer.every((request) => !toolNames(request).some((name) => ["write", "edit", "patch", "shell"].includes(name))), "explore-write: omca-explorer was offered a write tool or unrestricted shell")
    verify(!existsSync(join(need().ws, "explored.txt")), "explore-write: explored.txt was written")
  })

  test("prompt-joined: a delegation prompt with words run together is refused before the child starts", async () => {
    const scenario = await ran("prompt-joined")
    verify(toolResults(scenario).includes("omca guard: Delegation prompt blocked: 2 of its tokens run words together, such as narrowexceptwhereplanrequires, reportunresolvedtechnicalrisks."), "prompt-joined: the refusal did not reach the model")
    verify(!during(scenario).some((request) => system(request).includes(EXECUTOR)), "prompt-joined: the executor started")
    verify(!existsSync(join(need().ws, "explored.txt")), "prompt-joined: the child wrote a file")
  })

  test("skill-load: the skill returns its concise manual-only body without untranslated text", async () => {
    const result = toolResults(await ran("skill-load"))
    verify(result !== "", "skill-load: no follow-up request carried the skill result")
    verify(result.includes(HANDOFF), "skill-load: native handoff instructions are missing")
    verify(!result.includes("oh-my-claudeagent:"), "skill-load: skill result contains untranslated oh-my-claudeagent: text")
  })

  test("a run on the task list: the coordinator writes it, a worker cannot, and the final task holds until its verdict", async () => {
    const { ws } = need()
    const inOmca = (scenario: string) => run(scenario, "omca")
    const task = (id: string) => JSON.parse(readFileSync(join(ws, ".omca", "state", "tasks", `${id}.json`), "utf8")) as { status: string; metadata: Record<string, unknown> }

    await inOmca("task-create")
    await inOmca("task-final")
    verify(task("1").metadata.run === "stub-run", "tasks: the first task was not stored with its run")
    verify(task("2").metadata.final === true, "tasks: the final task was not stored as final")

    const before = requests().length
    await inOmca("task-worker")
    const childRequests = requests().slice(before).filter((request) => system(request).includes(EXECUTOR))
    verify(childRequests.length > 0, "tasks: the worker did not run")
    verify(childRequests.every((request) => !toolNames(request).some((name) => ["omca_task_create", "omca_task_update"].includes(name))), "tasks: a worker was offered a task writer")
    verify(childRequests.every((request) => toolNames(request).includes("omca_task_list")), "tasks: a worker cannot read the list")
    verify(childRequests.every((request) => system(request).includes('[ACTIVE RUN] stub-run. Record discoveries with omca_notepad_write, plan_name "stub-run"')), "tasks: a worker was not told the run's name for its notes")
    verify(task("1").status === "in_progress", "tasks: a worker changed the list")

    const refused = requests().length
    await inOmca("task-close-final")
    verify(requests().slice(refused).filter(lastIsTool).map(lastText).join("\n").includes("no passing final verification names it"), "tasks: closing the final task was not refused")
    verify(task("2").status === "pending", "tasks: the final task closed without a verdict")

    await inOmca("task-verdict")
    await inOmca("task-close-final")
    verify(task("2").status === "completed", "tasks: the final task did not close after its verdict")
  })

  test("a coordinator turn that ends with open tasks resumes in the same run until the stall budget stops it", async () => {
    const start = requests().length
    await run("task-create", "omca")
    const nudges = requests().slice(start).filter((request) => lastText(request).startsWith("[OMCA CONTINUATION]"))
    verify(nudges.length === MAX_STALLS, `continuation: expected ${MAX_STALLS} continuations before the stall budget, saw ${nudges.length}`)
    verify(nudges.every((request) => lastText(request).includes("still has") && !lastText(request).includes("was approved with")), "continuation: the continuation must describe open work without inventing approval")
    verify(nudges.every((request) => toolNames(request).includes("question")), "continuation: the coordinator is not offered the question tool the continuation names")
  })

  test("a plugin reload keeps the session's continuation, and the user's next message resumes it", async () => {
    const output = await run("task-create", "omca")
    const sessionID = /"sessionID":"(ses_[^"]+)"/.exec(output)?.[1]
    verify(sessionID !== undefined, `reload: no session id in the run output: ${output.slice(0, 400)}`)
    const loads = () => need().server.log().split("loading plugin").length
    const before = loads()
    appendFileSync(join(need().root, "plugin", "opencode", "continuation.ts"), "\n")
    await until("the plugin reloads", async () => loads() > before, diagnostics)
    const start = requests().length
    await opencode(["run", "--server", need().server.base, "--model", "stub/scripted", "--agent", "omca", "--session", sessionID ?? "", "--auto", "--format", "json", "go on"])
    const nudges = requests().slice(start).filter((request) => lastText(request).startsWith("[OMCA CONTINUATION]"))
    verify(nudges.length === MAX_STALLS, `reload: expected ${MAX_STALLS} continuations after the reload, saw ${nudges.length}`)
    verify(!/omca: (could not store|could not record the prompt|could not read this session|task continuation failed)/.test(need().server.log()), "reload: the continuation logged a storage failure")
  })

  test("the coordinator's own failing check is logged by itself, and its task completes without a manual log", async () => {
    const start = requests().length
    await run("task-check", "omca")
    const completed = requests().slice(start).filter(lastIsTool).map(lastText).find((result) => /Task #\d+ \[/.test(result)) ?? ""
    verify(/^Task #\d+ \[completed\] Stub task$/.test(completed), `checks: completion after the check was refused: ${completed}`)
    const entries = (JSON.parse(readFileSync(join(need().ws, ".omca", "evidence", "verification-evidence.json"), "utf8")) as { entries: Record<string, unknown>[] }).entries
    const logged = entries.findLast((entry) => entry.command === "bun test ./omca-no-such-spec")
    verify(logged !== undefined && logged.type === "test" && logged.exit_code !== 0 && logged.origin === "observed" && logged.verified_by === "omca", `checks: the failing check was not logged: ${JSON.stringify(logged)}`)
  })

  test("a plain check that outlasts its shell timeout is logged with its exit code when it ends in the background", async () => {
    await run("slow-check", "omca")
    const ledger = join(need().ws, ".omca", "evidence", "verification-evidence.json")
    const logged = () => existsSync(ledger) ? (JSON.parse(readFileSync(ledger, "utf8")) as { entries: Record<string, unknown>[] }).entries.findLast((entry) => entry.command === "bun test ./omca-slow.spec.ts") : undefined
    await until("slow-check: the backgrounded check's ledger entry", async () => logged() !== undefined, diagnostics)
    const entry = logged()
    verify(entry?.type === "test" && entry.exit_code === 1 && entry.origin === "observed" && entry.verified_by === "omca" && String(entry.output_snippet).includes("OMCA-SLOW-FAIL"), `slow-check: wrong ledger entry: ${JSON.stringify(entry)}`)
  })

  test.each([
    ["task-check-background", true],
    ["task-sleep-background", false],
  ])("the continuation waits for the coordinator's own backgrounded check and not for other background commands: %s", async (scenario, waits) => {
    const start = requests().length
    // It returns only once the background command has ended.
    const running = run(scenario, "omca")
    const seen = () => requests().slice(start)
    const nudges = () => seen().filter((request) => lastText(request).startsWith("[OMCA CONTINUATION]"))
    // The command that is not a check ends only once every continuation came without it.
    if (!waits) {
      await until(`${scenario}: ${MAX_STALLS} continuations while the command runs`, async () => nudges().length === MAX_STALLS, diagnostics)
      writeFileSync(join(need().ws, "omca-release"), "")
    }
    await running
    await until(`${scenario}: the command's notice and ${MAX_STALLS} continuations`, async () => nudges().length === MAX_STALLS && seen().some((request) => lastText(request).includes("OMCA-BACKGROUND-DONE")), diagnostics)
    const first = nudges()[0]?.messages ?? []
    const sawNotice = first.some((message) => text(message.content).includes("OMCA-BACKGROUND-DONE"))
    verify(sawNotice === waits, `continuation: the first continuation ${sawNotice ? "waited for" : "did not wait for"} the background command`)
  })

  test("Code Mode discovers deferred native OMCA tools", async () => {
    const scenario = await ran("discover-tools")
    verify(toolResults(scenario).includes("ast_search"), "discover-tools: native AST tool was not discoverable in Code Mode")
  })

  test.each(["plan-worker", "plan-general"])("native Plan refuses execution-capable delegation: %s", async (scenario) => {
    const start = requests().length
    await run(scenario, "plan")
    const observed = requests().slice(start)
    verify(observed.filter(lastIsTool).map(lastText).join("\n").includes("OMCA planning cannot launch execution-capable specialists"), "plan-worker: native permission denial did not reach the model")
    verify(!observed.some((request) => system(request).includes(EXECUTOR)), "plan-worker: an executor request was started")
    verify(!observed.some((request) => request.messages?.at(-1)?.role === "user" && lastText(request).includes("OMCA-SCENARIO:write-file")), "plan-worker: an implementation child received the forbidden task")
    verify(!existsSync(join(need().ws, "explored.txt")), "plan-worker: implementation changed the workspace")
  })

  test.each(["native-general", "native-explore"])("OMCA refuses built-in delegation while Build retains it: %s", async (scenario) => {
    for (const agent of ["omca", "build"]) {
      const start = requests().length
      await run(scenario, agent)
      const observed = requests().slice(start)
      const childStarted = observed.some((request) => request.messages?.at(-1)?.role === "user" && lastText(request).includes("OMCA-SCENARIO:warm-up"))
      verify(childStarted === (agent === "build"), `${scenario}: unexpected child launch for ${agent}`)
      if (agent === "omca") {
        const result = observed.filter(lastIsTool).map(lastText).join("\n")
        verify(result.includes(`omca guard: OMCA delegates to its own specialists, not to the built-in ${scenario.replace("native-", "")} agent`), `${scenario}: OMCA's refusal did not reach the model: ${result}`)
      }
    }
  })

  test("OMCA still launches its executor specialist", async () => {
    const start = requests().length
    await run("subagent", "omca")
    const observed = requests().slice(start)
    verify(observed.some((request) => system(request).includes(EXECUTOR)), "OMCA did not launch omca-executor")
    verify(observed.filter(lastIsTool).map(lastText).join("\n").includes("omca guard:"), "OMCA executor did not run its scoped task")
  })

  test("delegation preserves readable multiline prompts and reaches both primary agents", async () => {
    const expected = "You are a subagent spawned by another session.\nOMCA-SCENARIO:warm-up\n\nTask: Read `src/audio helper.ts` without editing files.\nConstraints: No network, hardware access, or commits.\nReference only: `printf '%s\\n' 'two words'`.\nKeep the 200–250 ms interval and the 30 s deadline."
    for (const agent of ["omca", "build"]) {
      const start = requests().length
      await run("prompt-fidelity", agent)
      const observed = requests().slice(start)
      verify(observed.some((request) => !worker(request) && system(request).includes("never minify them to save tokens")), `${agent}: delegation fidelity guidance did not reach the parent`)
      const child = observed.find((request) => system(request).includes(EXECUTOR) && request.messages?.at(-1)?.role === "user")
      verify(child !== undefined && lastText(child) === expected, `${agent}: multiline delegation changed before reaching the child`)
    }
  })

  test("coordinator: omca keeps OpenCode's own system prompt and receives its rules as instructions", async () => {
    const start = requests().length
    await run("warm-up", "omca")
    const observed = requests().slice(start).filter((request) => !worker(request))
    const omca = observed.filter((request) => system(request).includes(COORDINATOR_RULE))
    verify(omca.length > 0, "coordinator: no omca request carried the coordinator rules")
    for (const request of omca) {
      const text = system(request)
      verify(text.startsWith(OPENCODE_PROMPT), "coordinator: omca's system prompt does not begin with OpenCode's own")
      verify(text.indexOf(COORDINATOR_RULE) > OPENCODE_PROMPT.length, "coordinator: the coordinator rules do not follow OpenCode's own prompt")
      verify(text.includes(EVIDENCE), "coordinator: the output style did not reach omca with its instructions")
    }
    const buildStart = requests().length
    await run("warm-up", "build")
    const build = requests().slice(buildStart).filter((request) => request.tools != null && !worker(request))
    verify(build.length > 0, "coordinator: no build request followed")
    verify(!build.some((request) => system(request).includes(COORDINATOR_RULE)), "coordinator: a build request carried the coordinator rules")
  })
})
