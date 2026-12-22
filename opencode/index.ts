import { Agent, Model, Plugin, type Skill } from "@opencode/plugin"
import type { CommandInvocation } from "@opencode/plugin/promise/command"
import { realpathSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { isOlder, parseVersion } from "../src/core/doctor-checks.ts"
import { LEDGER } from "../src/core/omca-paths.ts"
import { runState } from "../src/core/native-tasks.ts"
import { NOTEPAD_SECTIONS, toPlanName } from "../src/core/notepad.ts"
import { ownTasks } from "../src/core/run-line.ts"
import { projectRoot } from "../servers/io.ts"
import { AUTOMATION_TOOLS, checkAgentTool, checkDelegation, checkEdit, checkShell, type GuardResult, HOST_MUTATORS, MEDIA_TOOLS, SESSION_DELEGATION } from "./guard.ts"
import { generate, parseModelRef } from "./lib.ts"
import { Omca } from "./rpc.ts"
import { operationScope } from "./permissions.ts"
import { backgroundRuns, recordCheck, shellEnd } from "./checks.ts"
import { COMMAND_SOURCE, createContinuation } from "./continuation.ts"
import { currentRun, readSnapshot, readTaskFiles, rootOf, TASKS_DIR } from "./state.ts"
import { registerTools } from "./tools.ts"
import { BUILT_IN_WORKERS, COORDINATOR, EXECUTION, PLANNING, READ_ONLY_AGENTS } from "./workflows.ts"

type Context = Plugin.Context
type ModelRef = NonNullable<Agent.Info["model"]>

const OPENCODE_FLOOR = "2.4.5"
const root = dirname(dirname(fileURLToPath(import.meta.url)))
const TIERS = ["opus", "sonnet", "haiku", "fable"]
const TASK_WRITERS = ["omca_task_create", "omca_task_update"]
const EDIT_TOOLS = ["write", "edit", "patch"]

class GuardDeny extends Error {
  constructor(reason: string) {
    super(`omca guard: ${reason}`)
  }
}

function enforce(result: GuardResult) {
  if (result.deny) throw new GuardDeny(result.reason)
}

// The plugin API does not expose the shell the shell tool runs in. OpenCode falls back to $SHELL
// when none is configured; without one on Windows this assumes PowerShell. The shell hook that
// fires for the same command carries the real shell.
const toolShell = (): string => process.env.SHELL ?? (process.platform === "win32" ? "powershell" : "bash")

// The shell tool resolves a relative or ~ workdir against the session's directory, as this does.
const resolveFrom = (base: string, path: string): string =>
  resolve(base, /^~(?=$|[\\/])/.test(path) ? homedir() + path.slice(1) : path)

// Mention offsets index the typed text, which the template replaces, so only the attachments carry over.
function expand(prompt: CommandInvocation["prompt"], template: string) {
  return {
    text: template.replaceAll("$ARGUMENTS", () => prompt.text),
    ...(prompt.files && { files: prompt.files.map(({ uri, name, description, source }) => ({ uri, ...(name !== undefined && { name }), ...(description !== undefined && { description }), ...(source !== undefined && { source }) })) }),
    ...(prompt.agents && { agents: prompt.agents.map(({ name }) => ({ name })) }),
    ...(prompt.skills && { skills: prompt.skills.map(({ id }) => ({ id })) }),
  }
}

function validModels(raw: unknown): Record<string, ModelRef> {
  const out: Record<string, ModelRef> = {}
  if (raw === undefined) return out
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("omca: models must be an object with opus, sonnet and/or haiku keys")
  }
  for (const [tier, ref] of Object.entries(raw as Record<string, unknown>)) {
    const parsed = parseModelRef(ref)
    if (!TIERS.includes(tier)) throw new Error(`omca: unknown model tier ${tier}`)
    else if (!parsed) throw new Error(`omca: models.${tier} must be provider/model[#variant]`)
    else out[tier] = parsed as ModelRef
  }
  // Search runs on the sonnet model until a cheaper one is named, never on the session's own.
  const haiku = out.haiku ?? out.sonnet
  return { ...out, ...(haiku && { haiku }) }
}

async function setup(ctx: Context) {
  const host = parseVersion(ctx.app.version)
  if (host !== undefined && host[0] > 0 && isOlder(host, OPENCODE_FLOOR)) {
    throw new Error(`OMCA needs OpenCode ${OPENCODE_FLOOR} or later; this is ${ctx.app.version}.`)
  }
  const data = generate(root)
  const models = validModels(ctx.options.models)

  const omcaAgents = new Set(data.agents.map((a) => a.id))
  const getsOutputStyle = new Map<string, boolean>()
  const efforts = new Map(data.agents.flatMap((a) => {
    const tier = models[a.tier]
    return a.effort && tier && tier.variant === undefined ? [[a.id, { effort: a.effort, tier }] as const] : []
  }))

  {
    const agents = data.agents.map((a) => {
      const model = models[a.tier]
      const fields: Partial<Agent.Info> = {
        mode: "subagent",
        hidden: false,
        description: a.description,
        system: a.system,
        ...(a.color === undefined ? {} : { color: a.color }),
        ...(model ? { model } : {}),
      }
      const actions = new Set([...a.deny, "subagent", ...SESSION_DELEGATION, "question", ...AUTOMATION_TOOLS, ...(READ_ONLY_AGENTS.has(a.id) ? ["edit", "shell", ...HOST_MUTATORS, ...MEDIA_TOOLS] : [])])
      const deny = [...actions].map((action) => ({ action, resource: "*", effect: "deny" as const }))
      return { id: a.id, fields, deny }
    })
    await ctx.agent.transform((editor) => {
      for (const { id, fields, deny } of agents) {
        editor.update(id, (agent) => {
          const selectedModel = agent.model
          Object.assign(agent, fields)
          if (selectedModel) agent.model = selectedModel
          agent.permissions = [...agent.permissions, ...deny]
        })
      }
      editor.update("omca", (agent) => {
        agent.name = Agent.Name.make("OMCA")
        agent.mode = "primary"
        agent.hidden = false
        agent.description = "Coordinate specialist agents with a checkout's task list and verification evidence"
        agent.instructions = { selected: `OMCA coordinator rules:\n${COORDINATOR}`, unselected: "The OMCA coordinator rules no longer apply." }
        agent.color = "#f97316"
        agent.permissions = [...agent.permissions, ...BUILT_IN_WORKERS.map((resource) => ({ action: "subagent", resource, effect: "deny" as const }))]
        if (!agent.model && models.opus) agent.model = models.opus
      })
    })
  }

  {
    const skills = data.skills.map(({ relPath, ...info }) => ({ ...info, path: join(root, relPath) }) as Skill.Info)
    await ctx.skill.transform((editor) => {
      for (const skill of skills) editor.add(skill)
    })
  }

  const sessionAt = (sessionID: string, signal?: AbortSignal) => ctx.session.get({ sessionID }, signal ? { signal } : undefined)
  const continuation = createContinuation({
    session: sessionAt,
    messages: (sessionID) => ctx.session.context({ sessionID }),
    tasks: (owner) => readTaskFiles(owner).tasks,
    rootOf,
    admit: (input) => ctx.session.synthetic(input),
    changed,
    load: (sessionID) => ctx.storage.get(`continuation/${sessionID}`),
    save: (sessionID, record) => record === undefined ? ctx.storage.remove(`continuation/${sessionID}`) : ctx.storage.set(`continuation/${sessionID}`, record),
  })
  // A checkout's sessions share its task list, so a run is a session's once it, or the coordinator that started it, took it on.
  const takenRuns = (session: { readonly parentID?: string | undefined }, sessionID: string) => continuation.takenRuns(session.parentID ?? sessionID)
  const runNotes = new Map<string, string | null>()
  async function runNote(sessionID: string, agent: string): Promise<string | null> {
    const held = runNotes.get(sessionID)
    if (held !== undefined) return held
    const session = await sessionAt(sessionID)
    const names = await takenRuns(session, sessionID)
    const run = names.length === 0 ? undefined : runState(ownTasks(readTaskFiles(rootOf(session.location.directory)).tasks, names))
    const note = run === undefined ? null
      : READ_ONLY_AGENTS.has(agent) ? `[ACTIVE RUN] ${run.name}. Put discoveries, issues and decisions in your report for the coordinator to record; do not call omca_notepad_write.`
      : `[ACTIVE RUN] ${run.name}. Record discoveries with omca_notepad_write, plan_name "${run.name}", in the section learnings, issues, decisions or problems.`
    runNotes.set(sessionID, note)
    return note
  }
  const snapshotFor = async (sessionID: string, signal: AbortSignal) => {
    const session = await sessionAt(sessionID, signal)
    const scope = await operationScope(ctx, { sessionID, ...(session.agent ? { agent: session.agent } : {}), signal })
    const { directory, root: owner } = scope
    if (realpathSync(owner) !== realpathSync(projectRoot(ctx.location.directory))) throw new Error("omca: session moved to another checkout; reopen OMCA at its current location")
    await scope.paths("read", [join(owner, TASKS_DIR), join(owner, LEDGER)], true)
    const names = await takenRuns(session, sessionID)
    let run
    let taken
    try {
      const tasks = readTaskFiles(owner).tasks
      const own = ownTasks(tasks, names)
      taken = (runState(own)?.open.length ?? 0) > 0
      run = currentRun(taken ? own : tasks)
    } catch {
      await scope.current()
      return readSnapshot(directory, sessionID)
    }
    if (run) {
      const pad = join(owner, ".omca", "notepads", toPlanName(run.name))
      await scope.paths("read", NOTEPAD_SECTIONS.map((section) => join(pad, `${section}.md`)), true)
    }
    await scope.current()
    return { ...readSnapshot(directory, sessionID, run?.name ?? null, taken ? names : undefined), isRunTaken: taken }
  }
  const rpc = await ctx.rpc.register(Omca, {
    snapshot: async (input, context) => {
      const { sessionID } = input as { sessionID: string }
      const snapshot = await snapshotFor(sessionID, context.signal)
      return { ...snapshot, continuation: await continuation.status(sessionID) }
    },
  })
  async function changed(sessionID: string) {
    try {
      await rpc.events.emit("updated", { sessionID })
    } catch (error) {
      console.error("omca: could not publish state invalidation; refresh OMCA to reload saved state", error)
    }
  }
  await registerTools(ctx, changed, continuation.touch)

  {
    const commands = data.commands.map(({ name, description, template }) => ({
      name,
      description,
      execute: async ({ sessionID, prompt, delivery }: CommandInvocation) => {
        await ctx.session.prompt({ ...expand(prompt, template), metadata: { source: COMMAND_SOURCE }, sessionID, delivery })
      },
    }))
    await ctx.command.transform((editor) => {
      for (const command of commands) editor.add(command)
      editor.add({
        name: "omca-plan",
        description: "Discuss an OMCA plan in native Plan mode without implementing it",
        execute: async ({ sessionID, prompt, delivery }) => {
          await ctx.session.switchAgent({ sessionID, agent: "plan" })
          await ctx.session.prompt({ ...expand(prompt, PLANNING), metadata: { source: COMMAND_SOURCE }, sessionID, delivery })
        },
      })
      editor.add({
        name: "omca-start-work",
        description: "Run a plan, or the open run on this checkout's task list, in Build or OMCA",
        execute: async ({ sessionID, prompt, delivery }) => {
          const session = await sessionAt(sessionID)
          if (session.agent === "plan") throw new Error("Switch to Build or OMCA before starting work")
          await ctx.session.switchAgent({ sessionID, agent: "omca" })
          await ctx.session.prompt({ ...expand(prompt, EXECUTION), metadata: { source: COMMAND_SOURCE }, sessionID, delivery })
        },
      })
    })
  }

  await ctx.permission.hook("evaluate", (event) => {
    if (event.agent === "plan" && event.action === "subagent" && event.resources.some((id) => id !== "explore" && !READ_ONLY_AGENTS.has(id))) {
      event.effect = "deny"
      event.message = "OMCA planning cannot launch execution-capable specialists"
    }
    if (event.agent === "plan" && SESSION_DELEGATION.includes(event.action)) {
      event.effect = "deny"
      event.message = "OMCA planning cannot start or prompt another session"
    }
  })

  await ctx.session.hook("context", async (event) => {
    if (event.agent === "omca") delete event.tools.todowrite
    else for (const tool of TASK_WRITERS) delete event.tools[tool]
    if (READ_ONLY_AGENTS.has(event.agent)) for (const tool of [...EDIT_TOOLS, "shell"]) delete event.tools[tool]
    if (event.agent === "plan") {
      for (const tool of ["omca_evidence_log", "omca_notepad_write", "omca_notepad_compact"]) delete event.tools[tool]
    }
    if (omcaAgents.has(event.agent)) {
      try {
        const note = await runNote(event.sessionID, event.agent)
        if (note !== null) event.system.push({ type: "text", text: note })
      } catch (error) {
        console.error("omca: could not name the active run for this worker", error)
      }
      return
    }
    if (!event.agent) return
    let primary = getsOutputStyle.get(event.agent)
    if (primary === undefined) {
      const agent = await ctx.agent.get({ agentID: event.agent })
      primary = agent.data.mode === "primary" || agent.data.mode === "all"
      getsOutputStyle.set(event.agent, primary)
    }
    if (primary && data.outputStyle) event.system.push({ type: "text", text: data.outputStyle })
  })

  await ctx.session.hook("prompt", (event) => continuation.prompt(event))

  await ctx.session.hook("experimental.idle", (event) => continuation.idle(event))

  await ctx.session.hook("compaction", (event) => {
    if (event.agent === "omca") event.system.push({ type: "text", text: "Keep the approved objective, pending child work, blockers, and next task. Re-read omca_task_list after compaction; the stored task list and evidence remain authoritative." })
  })

  // Applies the effort only where the model offers it as a variant: an unknown variant fails the request.
  // The host resolves an unchosen variant as "default".
  await ctx.session.hook("experimental.model.resolve", async (event) => {
    const wanted = efforts.get(event.agent)
    const chosen = event.model.variant !== undefined && event.model.variant !== "default"
    if (!wanted || chosen || event.model.providerID !== wanted.tier.providerID || event.model.id !== wanted.tier.id) return
    try {
      const listed = (await ctx.model.list()).data.find((model) => model.providerID === event.model.providerID && model.id === event.model.id)
      if (listed?.variants.some((variant) => variant.id === wanted.effort)) event.model = { ...event.model, variant: Model.VariantID.make(wanted.effort) }
    } catch (error) {
      console.error(`omca: could not read ${event.model.providerID}/${event.model.id}'s variants, so ${event.agent} runs at the model's default effort`, error)
    }
  })

  await ctx.shell.hook("create.before", async (event) => {
    const cwd = typeof event.cwd === "string" ? resolveFrom(ctx.location.directory, event.cwd) : ctx.location.directory
    enforce(checkShell(event.command, projectRoot(cwd), event.shell, cwd))
  })

  await ctx.tool.hook("execute.before", async (event) => {
    const input = (event.input ?? {}) as Record<string, unknown>
    enforce(checkAgentTool(event.agent, event.tool, String(input.agent ?? ""), omcaAgents))
    if (event.tool === "subagent") enforce(checkDelegation(String(input.prompt ?? "")))
    if (event.tool !== "shell" && !EDIT_TOOLS.includes(event.tool)) return
    const session = await sessionAt(event.sessionID)
    const directory = session.location.directory
    if (event.tool === "shell") {
      const cwd = typeof input.workdir === "string" ? resolveFrom(directory, input.workdir) : directory
      enforce(checkShell(String(input.command ?? ""), projectRoot(directory), toolShell(), cwd))
    } else {
      enforce(checkEdit(event.tool, input, directory))
    }
  })

  const background = backgroundRuns(async (run) => recordCheck(rootOf((await sessionAt(run.sessionID)).location.directory), run))
  const refresh = async (sessionID: string) => {
    await changed(sessionID)
    try {
      const { parentID } = await sessionAt(sessionID)
      if (parentID) await changed(parentID)
    } catch (error) {
      console.error("omca: could not refresh the parent session after a native mutation", error)
    }
  }

  await ctx.tool.hook("execute.after", async (event) => {
    if (event.tool !== "shell" && !EDIT_TOOLS.includes(event.tool)) return
    if (event.tool === "shell" && event.status === "completed") {
      const input = (event.input ?? {}) as Record<string, unknown>
      const output = event.result.output as { exitCode?: unknown; shellID?: unknown } | undefined
      const content = event.result.content
      const run = { sessionID: event.sessionID, messageID: event.messageID, callID: event.id, agent: event.agent, command: String(input.command ?? "") }
      try {
        if (typeof output?.exitCode !== "number" && typeof output?.shellID === "string") await background.started(output.shellID, run)
        else {
          const { location } = await sessionAt(event.sessionID)
          await recordCheck(rootOf(location.directory), {
            ...run,
            exitCode: typeof output?.exitCode === "number" ? output.exitCode : null,
            output: typeof content === "string" ? content : (content ?? []).map((part) => part.type === "text" ? part.text : "").join(""),
          })
        }
      } catch (error) {
        console.error("omca: could not log the shell run in the evidence ledger", error)
      }
    }
    await refresh(event.sessionID)
  })

  // A check moved to the background ends in an inbox notice that carries its exit code and output.
  const watching = new AbortController()
  void (async () => {
    try {
      for await (const event of ctx.event.subscribe({ types: ["session.inbox.enqueued"], signal: watching.signal })) {
        try {
          const end = event.type === "session.inbox.enqueued" ? shellEnd(event.data.item) : null
          if (end !== null && (await background.ended(end.shellID, end)) === true) await refresh(event.data.sessionID)
        } catch (error) {
          console.error("omca: could not log the background shell run in the evidence ledger", error)
        }
      }
      if (!watching.signal.aborted) console.error("omca: OpenCode ended its event stream, so checks moved to the background go unlogged")
    } catch (error) {
      if (!watching.signal.aborted) console.error("omca: stopped watching background shell runs, so their checks go unlogged", error)
    }
  })()
  return () => watching.abort()
}

export default Plugin.define({ id: "omca", setup })
