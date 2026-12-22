import type { EventResult } from "claude-code";
import { type Context, classify, type Finding } from "../src/core/destructive.ts";
import { GIT_ENV, type GitAnswer, gitQueries, gitVerdict } from "../src/core/git-state.ts";
import { isHookDisabled } from "../src/core/kill-switch.ts";
import { isRecord } from "../src/core/tool-input.ts";
import type { Features } from "./dispatch.ts";
import { type Host, reason, sessionOf } from "./host.ts";

const GIT_TIMEOUT_MS = 5000;

const deny = (reason: string): { answer: EventResult<"tool.check"> } => ({ answer: { decision: "deny", reason } });

const commandOf = (input: unknown): string => (isRecord(input) && typeof input["command"] === "string" ? input["command"] : "");

const shellOf = (tool: string): Context["shell"] => (tool === "PowerShell" ? "powershell" : "bash");

const MCP = /^mcp__/;
// `evidence_log` takes a command that already ran, as text.
const OWN_TOOL = /^mcp__plugin_oh-my-claudeagent_omca__/;
const SHELLS: ReadonlyMap<string, Context["shell"]> = new Map([
  ...(["shell", "bash", "sh", "zsh", "dash", "ksh"] as const).map((name) => [name, "bash"] as const),
  ...(["powershell", "pwsh"] as const).map((name) => [name, "powershell"] as const),
]);
const DIRECTORIES = ["cwd", "workdir", "working_directory", "workingDirectory", "working_dir", "workingDir", "directory", "dir"];
// A call that names one of these runs its command on another machine or in a container.
const ELSEWHERE = ["container", "container_id", "containerId", "pod", "host", "hostname"];

const LOCAL = /^(?:localhost|127\.0\.0\.1|::1)$/i;

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const texts = (value: unknown): string[] => [value].flat().map((item) => (isRecord(item) ? item["command"] : item)).filter(isText);
const quoted = (word: string): string => (/^[\w./:=@%+,-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`);
const joined = (words: unknown): string => (Array.isArray(words) ? texts(words).map(quoted).join(" ") : isText(words) ? words : "");

/**
 * The shell commands an MCP call carries, the shell that reads them and the directory they start in.
 * A server names its inputs as it likes, so this reads the usual names, and `code` and `script` only
 * where the call does not say their language is another one.
 */
function sentTo(tool: string, input: unknown): { commands: string[]; shell: Context["shell"]; start: string } {
  if (OWN_TOOL.test(tool) || !isRecord(input) || ELSEWHERE.some((name) => isText(input[name]) && !LOCAL.test(input[name]))) return { commands: [], shell: "bash", start: "" };
  const { language } = input;
  const named = [language, input["shell"]].filter(isText).flatMap((name) => SHELLS.get(name.toLowerCase().replace(/^.*[\\/]|\.exe$/g, "")) ?? [])[0];
  const args = joined(input["args"]);
  // A list in `command` holds one command's words, and one in `commands` several commands.
  const commands = [joined(input["command"]), joined(input["cmd"])].filter(isText).map((command) => (args === "" ? command : `${command} ${args}`));
  commands.push(...texts(input["commands"]));
  if (!isText(language) || named !== undefined) commands.push(...texts(input["script"]));
  if (named !== undefined) commands.push(...texts(input["code"]));
  return { commands, shell: named ?? "bash", start: DIRECTORIES.map((name) => input[name]).find(isText) ?? "" };
}

const run = (host: Host, argv: readonly string[]): Promise<GitAnswer> =>
  host.process.run(argv, { timeoutMs: GIT_TIMEOUT_MS, env: GIT_ENV }).then(
    ({ exitCode, stdout, stderr }) => ({ exitCode, stdout, stderr }),
    (error: unknown) => ({ error: reason(error) }),
  );

const symbolicRef = (host: Host, name: string): Promise<string | undefined> =>
  run(host, ["git", "symbolic-ref", "--quiet", "--short", name]).then((answer) =>
    "error" in answer || answer.exitCode !== 0 ? undefined : answer.stdout.split("\n")[0]?.trim() || undefined,
  );

// Read from local refs only, so deciding never waits on the network.
async function branchesOf(host: Host): Promise<Pick<Context, "branch" | "defaultBranch">> {
  const [branch, originHead] = await Promise.all([symbolicRef(host, "HEAD"), symbolicRef(host, "refs/remotes/origin/HEAD")]);
  return {
    ...(branch !== undefined && { branch }),
    ...(originHead !== undefined && { defaultBranch: originHead.replace(/^origin\//, "") }),
  };
}

async function contextOf(host: Host, shell: Context["shell"], isPush: boolean): Promise<Context> {
  const [home, cwd, root, branches] = await Promise.all([
    sessionOf(host).then(
      (session) => session.home,
      () => "",
    ),
    host.session.cwd().catch(() => undefined),
    host.session.root().catch(() => undefined),
    isPush ? branchesOf(host) : {},
  ]);
  return {
    shell,
    ...(home !== "" && { home }),
    ...(cwd !== undefined && { cwd }),
    ...(root !== undefined && { root }),
    ...branches,
  };
}

/** The deny reason for the git rules: one denied outright, or a whole-tree operation the repository says would discard work. */
async function gitReason(host: Host, finding: Extract<Finding, { kind: "git" }>): Promise<string | undefined> {
  if (finding.reason !== undefined) return finding.reason;
  const queries = gitQueries(finding.checks);
  const answers = await Promise.all(queries.map((query) => (query.argv === undefined ? undefined : run(host, query.argv))));
  return gitVerdict(queries, answers);
}

// The git rules read the repository of the session's directory, and an MCP server can run anywhere, so
// only the removal rules apply to it.
async function checkMcp(host: Host, tool: string, input: unknown): Promise<{ answer: EventResult<"tool.check"> } | undefined> {
  const { commands, shell, start } = sentTo(tool, input);
  for (const command of commands) {
    if (classify(command, { shell }) === undefined) continue;
    const ctx = await contextOf(host, shell, false);
    const finding = classify(command, ctx, start.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, ctx.home ?? "~"));
    if (finding?.kind === "catastrophic") return deny(finding.reason);
  }
  return undefined;
}

export const bashGuard: Features = {
  "tool.check": {
    pre: async (host, e) => {
      if (MCP.test(e.tool)) return checkMcp(host, e.tool, e.input);
      const command = commandOf(e.input);
      const shell = shellOf(e.tool);
      const first = classify(command, { shell });
      if (first === undefined) return undefined;
      if (first.kind === "catastrophic") return deny(first.reason);
      // A disabled guard still classifies with the context, because the catastrophic deny has no switch.
      const isDisabled = isHookDisabled(await host.env.OMCA_DISABLED_HOOKS(), "bash-guard");
      const ctx = await contextOf(host, shell, !isDisabled && first.kind === "git" && first.isForcePush);
      const finding = classify(command, ctx);
      if (finding?.kind === "catastrophic") return deny(finding.reason);
      if (isDisabled || finding?.kind !== "git") return undefined;
      const refusal = await gitReason(host, finding);
      return refusal === undefined ? undefined : deny(refusal);
    },
  },
};
