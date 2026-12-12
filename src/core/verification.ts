import type { EvidenceType } from "./evidence.ts";
import { isRecord } from "./tool-input.ts";

/** One agent's latest verification. `evidence_logged` turns true once a ledger entry records it. */
export type Verification = { command: string; at: number; exit_code: number | null; evidence_logged: boolean };

export const EVIDENCE_LOG_TOOL = "mcp__plugin_oh-my-claudeagent_omca__evidence_log";

// A runner missing from this list is never logged, so a miss is a false negative; the list grows
// only when a real runner goes unrecorded.
// `test` and `lint` take a suffix because the suffix narrows the check; `build` and `fmt`
// cannot, since build-and-deploy ships and fmt rewrites. The separator anchor keeps a flag
// value such as `--include=pytest` from reading as an invocation. A Windows shim name
// (`npm.cmd`, `bun.exe`) is the same runner.
const EXT = String.raw`(?:\.(?:cmd|exe))?`;
const RUNNER = new RegExp(
  String.raw`(^|[;&|(])\s*(just${EXT}\s+((test|lint)(-[A-Za-z0-9_]+)*|ci|fmt-check|typecheck|build|validate|check)|(npm|pnpm|yarn|bun)${EXT}\s+(test|run\s+(test|lint|build))|pytest${EXT}|cargo${EXT}\s+(test|build|check|clippy)|go${EXT}\s+(test|build|vet)|make${EXT}\s+(test|check|lint)|bats${EXT}|tsc${EXT}|ruff${EXT}\s+check|shellcheck${EXT}|uv${EXT}\s+run\s[^;&|]*pytest)([^-A-Za-z0-9_]|$)`,
);

export const classifierNote = (tool: string): string =>
  `This ${tool} call ran one of this repository's own verification runners (test, lint, build, or typecheck).`;

export const INVALID_LEDGER_REASON =
  "Verification evidence has invalid schema. Use the evidence_log MCP tool (NOT manual file writes). Required: entries[] with type, command, exit_code, output_snippet, timestamp fields.";

/** A quoted span is a mention, not an invocation: `echo "npm test"` runs no test. */
export function blankQuotedSpans(command: string): string {
  return command.replace(/"[^"\n]*"/g, '""').replace(/'[^'\n]*'/g, "''");
}

export function isVerificationCommand(command: string): boolean {
  return RUNNER.test(blankQuotedSpans(command));
}

const LINT_RUNNER = new RegExp(
  String.raw`^(?:just${EXT}\s+(?:lint|fmt-check)|\S+\s+run\s+lint|cargo${EXT}\s+clippy|go${EXT}\s+vet|make${EXT}\s+lint|ruff|shellcheck)`,
);
const BUILD_RUNNER = new RegExp(String.raw`^(?:just${EXT}\s+(?:typecheck|build)|\S+\s+run\s+build|cargo${EXT}\s+(?:build|check)|go${EXT}\s+build|tsc)`);

export type CheckType = Extract<EvidenceType, "build" | "test" | "lint">;

/** The ledger type of the first runner the command invokes: a typecheck is a build, and a runner that checks everything is a test. */
function verificationType(command: string): CheckType | null {
  const invocation = RUNNER.exec(blankQuotedSpans(command))?.[2];
  if (invocation === undefined) return null;
  return LINT_RUNNER.test(invocation) ? "lint" : BUILD_RUNNER.test(invocation) ? "build" : "test";
}

const NOT_A_RUN = /(?:^|\s)(?:--version|--help|-h|--collect-only|--no-run|--list)(?:[=\s]|$)/;
// A `&` that is no part of `&&`, `>&`, `<&` or `&>` sends what precedes it to the background.
const BACKGROUND = /(?<![&<>])&(?![&>])/;

/**
 * The ledger type of a plain check, one whose exit code the shell call reports as its own: a
 * single line whose last `&&` segment is the runner, with no pipe, `;`, `||`, background job,
 * heredoc or command substitution, and not a form that runs nothing such as `--version`.
 * Output redirection is fine. Null for every other command.
 */
export function plainCheckType(command: string): CheckType | null {
  const line = command.trim();
  if (/[\r\n`]|<<|\$\(/.test(line)) return null;
  const blanked = blankQuotedSpans(line);
  if (/[|;]/.test(blanked) || BACKGROUND.test(blanked)) return null;
  const last = blanked.split("&&").at(-1) ?? "";
  if (RUNNER.exec(last)?.index !== 0 || NOT_A_RUN.test(last)) return null;
  return verificationType(last);
}

/** The last `max` characters of a run's output, where a runner prints its summary. */
export function outputTail(output: string, max: number): string {
  const chars = Array.from(output.trim());
  return chars.length > max ? chars.slice(-max).join("") : chars.join("");
}

// The ledger entry, the turn line, the band and its prompt button quote the command, so a heredoc
// recorded whole would cost thousands of tokens wherever it is read back.
const QUOTED_COMMAND_CHARS = 200;

/** The line of a command that ran the check, cut to a length the surfaces can quote back. */
export function quotableCommand(command: string): string {
  const lines = command.split(/\r?\n/);
  const line = (lines.find(isVerificationCommand) ?? lines[0] ?? "").trim();
  const quoted = line.slice(0, QUOTED_COMMAND_CHARS);
  return quoted === command.trim() ? quoted : `${quoted}…`;
}

/** The Bash tool_response shape is undocumented, so anything else is null. */
export function exitCodeOf(toolResponse: unknown): number | null {
  if (!isRecord(toolResponse)) return null;
  const code = toolResponse["exitCode"] ?? toolResponse["exit_code"];
  return typeof code === "number" ? code : null;
}

/**
 * The exit code a failed Bash or PowerShell call reports on its first line, or null when the
 * shell never started, in which case the command did not run.
 */
export function failureExitCode(error: unknown): number | null {
  const code = typeof error === "string" ? /^Exit code (\d+)/.exec(error)?.[1] : undefined;
  return code === undefined ? null : Number(code);
}
