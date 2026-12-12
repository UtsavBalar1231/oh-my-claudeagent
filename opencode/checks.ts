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
