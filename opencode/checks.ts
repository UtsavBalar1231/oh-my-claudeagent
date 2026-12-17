import { createHash } from "node:crypto"
import { join } from "node:path"
import { isHookDisabled } from "../src/core/kill-switch.ts"
import { LEDGER } from "../src/core/omca-paths.ts"
import { outputTail, plainCheckType, quotableCommand } from "../src/core/verification.ts"
import { redact } from "../src/core/visual.ts"
import { ensureStateDir } from "../servers/io.ts"
import { isoTimestamp } from "../servers/tools/args.ts"
import { appendEvidence, SNIPPET_MAX_CHARS, VERIFIED_BY_MAX_CHARS } from "../servers/tools/evidence.ts"
import { ownedPath } from "./permissions.ts"

export type ShellRun = {
  sessionID: string
  messageID: string
  callID: string
  agent: string
  command: string
  /** Null while the command runs in the background. */
  exitCode: number | null
  output: string
}

/**
 * Logs a finished plain test, build or lint shell run in the checkout's evidence ledger, as Claude
 * Code's verification recorder does; the append rotates the ledger when it is over its cap, since
 * OpenCode never starts the omca server. Returns whether it wrote an entry.
 */
export async function recordCheck(root: string, run: ShellRun, now = new Date()): Promise<boolean> {
  if (run.exitCode === null || run.agent === "plan" || isHookDisabled(process.env.OMCA_DISABLED_HOOKS, "verification-recorder")) return false
  const type = plainCheckType(run.command)
  if (type === null) return false
  const path = join(root, LEDGER)
  ownedPath(root, path)
  ownedPath(root, `${path}.lock`)
  ensureStateDir(root)
  const { isAppended } = await appendEvidence(root, {
    type,
    command: quotableCommand(run.command),
    exit_code: run.exitCode,
    output_snippet: outputTail(redact(run.output, "", "<masked>").text, SNIPPET_MAX_CHARS),
    timestamp: isoTimestamp(now),
    ...(run.agent && { verified_by: Array.from(run.agent).slice(0, VERIFIED_BY_MAX_CHARS).join("") }),
    origin: "observed",
    record_id: createHash("sha256").update(JSON.stringify([run.sessionID, run.messageID, run.callID])).digest("hex"),
    provenance: { adapter: "opencode", session_id: run.sessionID, message_id: run.messageID, call_id: run.callID },
  }, async () => ownedPath(root, path), undefined, now)
  return isAppended
}

type ShellStart = Omit<ShellRun, "exitCode" | "output">
type ShellEnd = { exitCode: number; output: string }

// A run's start and its end can reach the adapter in either order, so whichever comes first waits
// for the other, and each side keeps only its newest entries.
const KEPT_RUNS = 64

/** Pairs the call that moved a shell run to the background with the notice of its end, by shell id. */
export function backgroundRuns<R>(record: (run: ShellRun) => Promise<R>) {
  const starts = new Map<string, ShellStart>()
  const ends = new Map<string, ShellEnd>()
  const keep = <V>(map: Map<string, V>, id: string, value: V): undefined => {
    map.set(id, value)
    const oldest = map.keys().next()
    if (map.size > KEPT_RUNS && !oldest.done) map.delete(oldest.value)
    return undefined
  }
  return {
    started(id: string, start: ShellStart): Promise<R> | undefined {
      const end = ends.get(id)
      if (end === undefined) return keep(starts, id, start)
      ends.delete(id)
      return record({ ...start, ...end })
    },
    ended(id: string, end: ShellEnd): Promise<R> | undefined {
      const start = starts.get(id)
      if (start === undefined) return keep(ends, id, end)
      starts.delete(id)
      return record({ ...start, ...end })
    },
  }
}

const recordOf = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined

/**
 * The shell id, exit code and output of a background shell run that OpenCode's inbox notice reports
 * finished, or null for any other item: another notice, or a run cancelled, failed or ended by a signal.
 */
export function shellEnd(item: { type: string; payload?: unknown }): ({ shellID: string } & ShellEnd) | null {
  const payload = item.type === "synthetic" ? recordOf(item.payload) : undefined
  const meta = recordOf(payload?.metadata)
  if (meta?.source !== "shell" || meta.state !== "completed" || typeof meta.shellID !== "string" || typeof meta.exit !== "number") return null
  const text = typeof payload?.text === "string" ? payload.text : ""
  return { shellID: meta.shellID, exitCode: meta.exit, output: text.replace(/^<background-result [\s\S]*?">\n/, "").replace(/\n?<\/background-result>\s*$/, "") }
}
