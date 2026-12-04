import { appendFileSync } from "node:fs"

type Json = Record<string, unknown>
type Tool = { function: { name: string; parameters?: { properties?: Record<string, Json>; required?: string[] } } }
type Message = { role: string; content?: unknown }
type Call = { name: string; arguments: string }

const log = process.env.STUB_LOG
if (!log) throw new Error("STUB_LOG is required")

const SCENARIOS: Record<string, { tool: string; args: Json }> = {
  "shell-no-verify": { tool: "shell", args: { command: "git commit --allow-empty --no-verify -m omca-stub" } },
  subagent: { tool: "subagent", args: { agent: "omca-executor", description: "omca stub", prompt: "OMCA-SCENARIO:shell-no-verify" } },
  "prompt-fidelity": { tool: "subagent", args: { agent: "omca-executor", description: "Read task contract", prompt: "OMCA-SCENARIO:warm-up\n\nTask: Read `src/audio helper.ts` without editing files.\nConstraints: No network, hardware access, or commits.\nReference only: `printf '%s\\n' 'two words'`.\nKeep the 200–250 ms interval and the 30 s deadline." } },
  "prompt-joined": { tool: "subagent", args: { agent: "omca-executor", description: "Joined prompt", prompt: "OMCA-SCENARIO:write-file\n\nKeep scope narrowexceptwhereplanrequires and reportunresolvedtechnicalrisks." } },
  "skill-load": { tool: "skill", args: { id: "omca-handoff" } },
  "slop-write": { tool: "write", args: { path: "slop.sh", content: '# ----------\nuser_name="$input_value"\n' } },
  "explore-write": { tool: "subagent", args: { description: "omca stub", prompt: "OMCA-SCENARIO:write-file" } },
  "plan-worker": { tool: "subagent", args: { agent: "omca-executor", description: "forbidden plan worker", prompt: "OMCA-SCENARIO:write-file" } },
  "plan-general": { tool: "subagent", args: { agent: "general", description: "forbidden general worker", prompt: "OMCA-SCENARIO:write-file" } },
  "native-general": { tool: "subagent", args: { agent: "general", description: "native general worker", prompt: "OMCA-SCENARIO:warm-up" } },
  "native-explore": { tool: "subagent", args: { agent: "explore", description: "native explore worker", prompt: "OMCA-SCENARIO:warm-up" } },
  "discover-tools": { tool: "execute", args: { code: 'return search({namespace:"omca",query:"ast_search"});' } },
  "task-create": { tool: "omca_task_create", args: { subject: "Stub task", description: "Done when the stub says so", metadata: { run: "stub-run" } } },
  "task-final": { tool: "omca_task_create", args: { subject: "Final verification", description: "Review the run", metadata: { run: "stub-run", final: true } } },
  "task-close-final": { tool: "omca_task_update", args: { taskId: "2", status: "completed" } },
  "task-verdict": { tool: "omca_evidence_log", args: { evidence_type: "final_verification", command: "stub review", exit_code: 0, output_snippet: "COMPLETE", task_id: "2" } },
  "task-first-done": { tool: "omca_task_update", args: { taskId: "1", status: "completed" } },
  "task-first-start": { tool: "omca_task_update", args: { taskId: "1", status: "in_progress" } },
  "task-handoff": { tool: "subagent", args: { agent: "omca-executor", description: "task worker", prompt: "OMCA-SCENARIO:task-first-done" } },
  "write-file": { tool: "write", args: { path: "explored.txt", content: "explored\n" } },
  "check-background": { tool: "shell", args: { command: "sleep 5; bun test --help; echo OMCA-BACKGROUND-DONE", timeout: 1000 } },
  "sleep-background": { tool: "shell", args: { command: "sleep 5; echo OMCA-BACKGROUND-DONE", timeout: 1000 } },
  "failing-check": { tool: "shell", args: { command: "bun test ./omca-no-such-spec" } },
  "check-logged": { tool: "omca_evidence_log", args: { evidence_type: "test", command: "bun test ./omca-no-such-spec", exit_code: 1, output_snippet: "no spec matched" } },
  "task-complete-created": { tool: "omca_task_update", args: { taskId: "$CREATED", status: "completed" } },
}
const SEQUENCES: Record<string, string[]> = {
  "task-check-unlogged": ["task-create", "failing-check", "task-complete-created"],
  "task-check-logged": ["task-create", "failing-check", "check-logged", "task-complete-created"],
  "task-check-background": ["task-create", "check-background"],
  "task-sleep-background": ["task-create", "sleep-background"],
  "task-worker": ["task-first-start", "task-handoff"],
}
const SUBAGENT_ID = "omca-explorer"

function text(content: unknown): string {
  if (typeof content === "string") return content
  if (Array.isArray(content)) return content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("\n")
  return ""
}

function fillArgs(tool: Tool, known: Json): Json {
  const params = tool.function.parameters ?? {}
  const props = params.properties ?? {}
  const args: Json = {}
  for (const key of params.required ?? []) {
    if (props[key]?.type === "string") args[key] = "omca-stub"
  }
  for (const [key, value] of Object.entries(known)) if (key in props) args[key] = value
  if (tool.function.name === "subagent") {
    const idKey = Object.keys(props).find((key) => !(key in known) && /agent|type/i.test(key))
    if (idKey) args[idKey] = SUBAGENT_ID
  }
  return args
}

function pickCall(body: Json): Call | undefined {
  const tools = (body.tools ?? []) as Tool[]
  const messages = (body.messages ?? []) as Message[]
  const asked = messages.findLastIndex((message) => message.role === "user")
  if (!tools.length || asked === -1) return undefined
  const name = text(messages[asked]?.content).match(/OMCA-SCENARIO:([\w-]+)/)?.[1]
  const step = name ? (SEQUENCES[name] ?? [name])[messages.slice(asked + 1).filter((message) => message.role === "tool").length] : undefined
  const scenario = step ? SCENARIOS[step] : undefined
  const tool = tools.find((t) => t.function.name === scenario?.tool)
  if (!scenario || !tool) return undefined
  const created = messages.map((message) => /Task #(\d+) created/.exec(text(message.content))?.[1]).filter(Boolean).at(-1) ?? ""
  return { name: tool.function.name, arguments: JSON.stringify(fillArgs(tool, scenario.args)).replaceAll('"$CREATED"', JSON.stringify(created)) }
}

function chunk(id: string, model: string, delta: Json, finish: string | null = null) {
  const payload = { id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta, finish_reason: finish }] }
  return `data: ${JSON.stringify(payload)}\n\n`
}

function stream(id: string, model: string, call: Call | undefined) {
  const parts = [chunk(id, model, { role: "assistant", content: "" })]
  if (call) {
    parts.push(chunk(id, model, { tool_calls: [{ index: 0, id: `call_${id}`, type: "function", function: { name: call.name, arguments: call.arguments } }] }))
    parts.push(chunk(id, model, {}, "tool_calls"))
  } else {
    parts.push(chunk(id, model, { content: "ok" }))
    parts.push(chunk(id, model, {}, "stop"))
  }
  parts.push("data: [DONE]\n\n")
  return new Response(parts.join(""), { headers: { "content-type": "text/event-stream" } })
}

function complete(id: string, model: string, call: Call | undefined) {
  const message = call
    ? { role: "assistant", content: null, tool_calls: [{ id: `call_${id}`, type: "function", function: call }] }
    : { role: "assistant", content: "ok" }
  return Response.json({
    id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message, finish_reason: call ? "tool_calls" : "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  })
}

let seq = 0
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const url = new URL(req.url)
    if (req.method !== "POST" || url.pathname !== "/v1/chat/completions") return new Response("not found", { status: 404 })
    const body = (await req.json()) as Json
    appendFileSync(log, JSON.stringify(body) + "\n")
    const id = `stub${++seq}`
    const model = String(body.model ?? "scripted")
    const call = pickCall(body)
    return body.stream ? stream(id, model, call) : complete(id, model, call)
  },
})

console.log(`listening ${server.port}`)
