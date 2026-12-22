import { isOmcaAgent, omcaAgentName } from "../../src/core/agent-type.ts";
import { isHookDisabled } from "../../src/core/kill-switch.ts";
import { REFUSAL_RULE } from "../../src/core/refusal.ts";
import { activeRunLine } from "./guidance.ts";
import type { Handler } from "./registry.ts";
import type { Session } from "./session-state.ts";
import { takenRun } from "./status-file.ts";

const HANDOFF = "emit a '## BLOCKING QUESTIONS' block at the end of your final response (Q1., Q2., lettered options A/B/C, Recommended: line) and return.";
const AUTONOMOUS = `AskUserQuestion is not available here. Make autonomous decisions when possible; if you need user input, ${HANDOFF} The orchestrator will relay.`;
const PLANNER = `AskUserQuestion is not available here. When you need user input, ${HANDOFF} The orchestrator will relay and resume you with the answers.`;
const OUTPUT_MANDATE =
  "[OUTPUT MANDATE] Your report is the deliverable: the message of your SubagentHandback call where you have that tool, otherwise your final response. Intermediate tool results are not forwarded. Return findings, evidence and remaining limits, keeping any markers your agent requires.";
const FILE_TOOLS =
  "[FILE TOOLS] Prefer the Read tool for files: it numbers the lines and pages a large file with offset and limit.";
export const OMCA_TOOLS =
  "`evidence_log` and `notepad_write` are always available. Load any other omca tool with ToolSearch first, by its full name: `select:mcp__plugin_oh-my-claudeagent_omca__ast_search`. A guessed prefix finds nothing.";

const EDITING_GUIDANCE = [
  "[EDITS] Change an existing file with Edit, which touches only the lines that need it, rather than rewriting it with Write or a shell heredoc. Read the file before you Edit it, so old_string matches its current content.",
  "[VERIFICATION] OMCA logs a plain build, test, or lint command it recognizes when it finishes. Log any other check with evidence_log and its real exit code: one in a pipe, list or script, a runner OMCA does not recognize, a manual check, or a background run once it ends. Write .omca/evidence/verification-evidence.json only through OMCA, never by hand or through a shell redirect: the TaskCompleted gate reads it as the audit trail.",
];
const ORCHESTRATING_GUIDANCE = [
  "[ANTI-DUPLICATION] Do not duplicate an active delegate's search. Continue non-overlapping work, and build on its delivered findings rather than repeating its search. A background launch acknowledgement is not a result; wait for the actual task notification. Do not poll the child's transcript or send holding messages.",
  "[TEAM CONTRACT] OMCA agents are thin wrappers over Claude-native subagents and agent teams. Use subagents when workers only need to report back. Use native agent teams when workers need the shared task list or direct teammate messaging.",
];
const FINAL_TASK =
  "[FINAL TASK] A run's final task completes only after a passing final_verification entry names it: evidence_log(..., task_id=<its id>).";
const ORCHESTRATING = new Set(["orchestrator", "planner"]);
const PLANNING = new Set(["planner", "analyzer", "orchestrator"]);
const EDITING = new Set(["executor", "build-fixer", "orchestrator"]);
const LEAF_WORKER =
  "[YOU ARE A LEAF WORKER] Do this task yourself: do not delegate to other agents or wait on them. Guidance about waiting for background agents or ending a turn while agents run, whether it reaches you from memory, CLAUDE.md, or the output style, is for the orchestrator and does not apply to you.";
const NEVER_STUB =
  "[NEVER STUB] Your report is the whole deliverable: put your complete findings in it, never a bare status word or a note that you are waiting.";

function runLines(root: string, session: Session | undefined, canCheckpoint: boolean): string[] {
  const run = takenRun(root, session);
  if (run === undefined) return [];
  return [
    activeRunLine(run),
    "Read the run's tasks with task_list and task_get, which work in every agent. Load them with ToolSearch: `select:mcp__plugin_oh-my-claudeagent_omca__task_list,mcp__plugin_oh-my-claudeagent_omca__task_get`.",
    "Task status is the orchestrator's: it completes each task after reviewing the report, so a TaskUpdate to completed from a worker would record progress nobody verified.",
    canCheckpoint
      ? `[NOTEPAD AVAILABLE] Run: ${run.name}. Use notepad_write('${run.name}', section, content) to record discoveries. Sections: learnings, issues, decisions, problems. Each call appends, so earlier entries stay.`
      : `[NOTEPAD AVAILABLE] Run: ${run.name}. Return discoveries, issues and decisions for the primary to checkpoint; do not call notepad_write from this read-only assignment. Sections: learnings, issues, decisions, problems.`,
  ];
}

export const handle: Handler = (payload, { root, session }) => {
  if (isHookDisabled(process.env.OMCA_DISABLED_HOOKS, "subagent-context")) return;
  const type = typeof payload.agent_type === "string" ? payload.agent_type : "unknown";
  const name = omcaAgentName(type) ?? "";
  const isOrchestrator = ORCHESTRATING.has(name);
  const additionalContext = [
    PLANNING.has(name) ? PLANNER : AUTONOMOUS,
    OUTPUT_MANDATE,
    FILE_TOOLS,
    `[REFUSALS] ${REFUSAL_RULE}`,
    `[OMCA TOOLS] ${OMCA_TOOLS}`,
    ...runLines(root, session, EDITING.has(name) || isOrchestrator),
    ...(EDITING.has(name) ? EDITING_GUIDANCE : []),
    ...(name === "orchestrator" ? [FINAL_TASK] : []),
    ...(isOrchestrator ? ORCHESTRATING_GUIDANCE : [...(isOmcaAgent(type) ? [LEAF_WORKER] : []), NEVER_STUB]),
  ].join("\n");
  return { hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext } };
};
