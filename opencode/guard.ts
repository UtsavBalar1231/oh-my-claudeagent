import { resolve } from "node:path"
import { type DenyOnce, judgeWrite } from "../src/core/comments.ts"
import { isHookDisabled } from "../src/core/kill-switch.ts"
import { spacing } from "./spacing.ts"
import { BUILT_IN_WORKERS, READ_ONLY_AGENTS } from "./workflows.ts"
export { checkShell, shellKind, type GuardResult } from "../servers/shell-guard.ts"
import type { GuardResult } from "../servers/shell-guard.ts"
const ALLOW: GuardResult = { deny: false }
const MUTATING_TOOLS = ["write", "edit", "patch", "shell"]
// OpenCode's own tools that change a session, worktree or artifact. Their listing and reading
// tools stay open to read-only agents.
export const HOST_MUTATORS = [
  "opencode_session_rename", "opencode_session_move", "opencode_session_interrupt",
  "opencode_worktree_create", "opencode_worktree_remove",
  "opencode_artifact_create", "opencode_artifact_update", "opencode_artifact_delete",
]
export const MEDIA_TOOLS = ["generate_image", "generate_video"]
// An automation runs a prompt, code or a shell command later and unattended, so only the
// coordinator schedules one. `automation_list` stays open.
export const AUTOMATION_TOOLS = ["automation_create", "automation_update", "automation_pause", "automation_resume", "automation_delete"]
// Creating or prompting another session hands it work, which a specialist never does.
export const SESSION_DELEGATION = ["opencode_session_create", "opencode_session_prompt"]

/**
 * The specialists' contract, held at the call: permission rules from the user's config or the
 * session come after the agent's own and can allow what its deny rules refuse.
 */
export function checkAgentTool(agent: string, tool: string, target: string, specialists: ReadonlySet<string>): GuardResult {
  if (READ_ONLY_AGENTS.has(agent) && [MUTATING_TOOLS, HOST_MUTATORS, MEDIA_TOOLS].some((tools) => tools.includes(tool))) {
    return { deny: true, reason: `${agent} is read-only, so it cannot run ${tool}` }
  }
  if (specialists.has(agent) && AUTOMATION_TOOLS.includes(tool)) {
    return { deny: true, reason: `${agent} is a specialist, so it cannot schedule automations` }
  }
  if (tool !== "subagent" && !SESSION_DELEGATION.includes(tool)) return ALLOW
  if (specialists.has(agent)) return { deny: true, reason: `${agent} is a specialist and does not delegate` }
  if (tool === "subagent" && agent === "omca" && BUILT_IN_WORKERS.includes(target)) {
    return { deny: true, reason: `OMCA delegates to its own specialists, not to the built-in ${target} agent` }
  }
  return ALLOW
}

const addedLines = (section: string): string =>
  section
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .map((line) => line.slice(1))
    .join("\n")

function editInputs(tool: string, input: Record<string, unknown>, projectRoot: string): Record<string, unknown>[] {
  const path = (p: unknown) => resolve(projectRoot, String(p))
  if (tool === "write") return [{ file_path: path(input.path), content: input.content }]
  if (tool === "edit") return [{ file_path: path(input.path), new_string: input.newString }]
  if (tool !== "patch") return []
  const text = String(input.patchText ?? "")
  const headers = [...text.matchAll(/^[ \t]*\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)]
  return headers.map((header, i) => ({
    file_path: path((header[1] ?? "").trim()),
    content: addedLines(text.slice(header.index, headers[i + 1]?.index)),
  }))
}

// Measured: no clean delegation prompt (725 from Claude Code, 171 from OpenCode) or repository
// document went past 3 missing spaces, and with a tenth of their spaces deleted, 95% of the Claude
// Code prompts reach both limits.
const MIN_MISSING = 5
const MIN_MISSING_RATE = 0.01
const EXAMPLES = 4

export function checkDelegation(prompt: string): GuardResult {
  if (isHookDisabled(process.env.OMCA_DISABLED_HOOKS, "delegation-guard")) return ALLOW
  const { words, joined, missing } = spacing(prompt)
  if (missing < MIN_MISSING || missing / (words + missing) < MIN_MISSING_RATE) return ALLOW
  const examples = joined.toSorted((a, b) => b.words.length - a.words.length).slice(0, EXAMPLES).map(({ token }) => token)
  return {
    deny: true,
    reason: `Delegation prompt blocked: ${joined.length} of its tokens run words together, such as ${examples.join(", ")}. The child reads the prompt as its whole brief, so send it again as readable sentences with a space between every word, and put identifiers, paths and commands in backticks.`,
  }
}

// The gate lets a repeat of the finding it last denied through, so the adapter process keeps
// that denial for as long as it runs.
const lastDenial: DenyOnce = new Map()

export function checkEdit(tool: string, input: Record<string, unknown>, projectRoot: string): GuardResult {
  if (process.env.OMCA_COMMENT_GATE !== "deny" || isHookDisabled(process.env.OMCA_DISABLED_HOOKS, "comment-gate")) return ALLOW
  for (const editInput of editInputs(tool, input, projectRoot)) {
    const verdict = judgeWrite("deny", editInput, lastDenial)
    if (verdict?.kind === "deny") return { deny: true, reason: verdict.reason }
  }
  return ALLOW
}
