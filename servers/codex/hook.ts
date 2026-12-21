import { observe } from "./activity.ts";
import { checkShell } from "../shell-guard.ts";
import { isHookDisabled } from "../../src/core/kill-switch.ts";
import { chatStyle, progress } from "./chat.ts";
import { guidance, intent } from "./intent.ts";
import { isRecord } from "../../src/core/tool-input.ts";
import { mutate, owner, read, summary } from "./state.ts";

export async function hook(input: unknown): Promise<Record<string, unknown>> {
  if (!isRecord(input) || typeof input.cwd !== "string") return {};
  const event = input.hook_event_name;
  const disabled = process.env.OMCA_DISABLED_HOOKS;
  if (isHookDisabled(disabled, "codex")) return {};
  if ((event === "PreToolUse" && input.tool_name === "update_plan") || event === "PostToolUse" || event === "SubagentStart" || event === "SubagentStop") {
    if (!isHookDisabled(disabled, "tracking") && input.session_id) {
      const sidebar = await observe(owner(input.cwd, input.session_id, input.session_id), input).catch(() => {});
      if (sidebar) return { hookSpecificOutput: { hookEventName: event, additionalContext: sidebar } };
    }
    return {};
  }
  if (event === "PreToolUse") {
    const tool = input.tool_input;
    if (!isRecord(tool) || !["Bash", "shell", "exec_command", "shell_command"].includes(String(input.tool_name))) return {};
    const cmd = tool.command ?? tool.cmd;
    if (typeof cmd !== "string") return {};
    const result = checkShell(cmd, input.cwd, process.platform === "win32" ? "pwsh" : "bash",
      typeof tool.workdir === "string" ? tool.workdir : input.cwd);
    return result.deny ? { hookSpecificOutput: { hookEventName: event, permissionDecision: "deny", permissionDecisionReason: result.reason } } : {};
  }
  if (input.agent_id || !input.session_id) return {};
  const o = owner(input.cwd, input.session_id, input.session_id);
  const run = read(o).runs.at(-1);
  if (event === "SessionStart") {
    return { hookSpecificOutput: { hookEventName: event, additionalContext:
      progress(run) + ". OMCA recognizes natural-language requests. Start execution only on direct instruction. Use native permissions. Inspect status before continuing. Treat previous checks as historical." + (isHookDisabled(disabled, "chat") ? "" : " " + chatStyle) } };
  }
  const route = event === "UserPromptSubmit" && typeof input.prompt === "string" ? intent(input.prompt, run?.phase) : undefined;
  if (!isHookDisabled(disabled, "tracking")) await observe(o, { ...input, editing: route === "edit" }).catch(() => {});
  if (route && route !== "pause" && !isHookDisabled(disabled, "intent")) {
    return { hookSpecificOutput: { hookEventName: event, additionalContext: guidance(route) } };
  }
  if (run?.phase !== "running" || isHookDisabled(disabled, "task-continuation")) return {};
  const pause = event === "Interrupt" || route === "pause";
  if (!pause && event !== "Stop") return {};
  let reason = "";
  await mutate(o, (runs) => {
    const current = runs.at(-1);
    if (!current || current.id !== run.id || current.phase !== "running") return;
    current.stalls = current.seen === current.revision ? current.stalls + 1 : 0;
    current.seen = current.revision;
    if (pause || current.rounds >= 10 || current.stalls >= 3) {
      current.phase = "paused";
      current.revision++;
      return;
    }
    current.rounds++;
    reason = summary(current) + ". Continue the explicitly started OMCA run. Inspect status, check the next task, or pause if user input is required.";
  });
  return reason ? { decision: "block", reason } : {};
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await hook(await Bun.stdin.json())));
  } catch (error) {
    console.error("OMCA hook unavailable", error instanceof Error ? error.message : "invalid input");
    console.log("{}");
  }
}
