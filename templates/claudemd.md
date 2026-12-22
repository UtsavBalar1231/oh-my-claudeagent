# oh-my-claudeagent orchestration guidance

Claude Code session with **oh-my-claudeagent** (OMCA) installed. OMCA adds specialist agents, evidence-gated plan runs, structural code search and guardrails. OMCA's server adds this guidance to the first prompt of each session and again after compaction. The output style at `output-styles/omca-default.md` carries the always-on principles, negative constraints, and communication rules; this guidance carries the entrypoints, the agent catalog and the workflow.

## Entrypoints

Slash commands always available. Keyword triggers activate only when `enableKeywordTriggers` is on (opt-in, off by default).

| Need                     | Keyword                | Slash command                            |
| ------------------------ | ---------------------- | ---------------------------------------- |
| Setup                    | "setup omca"           | /oh-my-claudeagent:omca-setup            |
| Create plan              | "create plan"          | /oh-my-claudeagent:plan <task>           |
| Gap-analyze a draft plan | "run analyzer"         | /oh-my-claudeagent:analyzer              |
| Review a draft plan      | none                   | /oh-my-claudeagent:reviewer              |
| Start execution          | none                   | /oh-my-claudeagent:start-work            |
| Fix broken build         | "fix build"            | /oh-my-claudeagent:build-fixer           |
| Session handoff          | "handoff" (advisory nudge only) | /oh-my-claudeagent:handoff      |

`/omca` opens OMCA's pane (Agents, Evidence, Notepad), and `/tasklist` opens the Tasks pane. `/omca stats` shows what each agent cost, and `/omca doctor` checks the environment.

## Start with the skill that fits

When the request matches one of these, invoke the skill with the `Skill` tool as your first step, without being asked:

- Something is broken at runtime (wrong output, a crash, a flaky or silent failure): `oh-my-claudeagent:debugging`
- A build, type check or dependency install fails: `oh-my-claudeagent:build-fixer`, with the failing command and its error as the arguments
- Code should be deduplicated, extracted or restructured with the same behavior: `oh-my-claudeagent:refactor`
- Commits to split, a rebase, or a search through history: `oh-my-claudeagent:git-master`

## Agent catalog

Three tiers. `sonnet` runs the routine workers (explorer, executor, researcher) at `high`, `opus` runs the planners and the agents whose work turns on judgment, and `fable` runs the architect. An alias follows the main conversation's model when the session runs one from the same family, and otherwise resolves per provider, so a tier can land on an older model on some third-party providers. Each agent declares the tier and effort its role needs; as the main-thread agent, the orchestrator runs at the session's effort instead.

| Agent             | Model            | Effort  | Use when                                                                 |
| ----------------- | ---------------- | ------- | ------------------------------------------------------------------------ |
| orchestrator      | opus             | high    | Orchestration: free-form and plan execution (via `/start-work` command) |
| planner           | opus             | high    | Interviewing the user, deep-dive dialogue, producing structured plans    |
| analyzer          | opus             | high    | Pre-execution gap analysis on a draft plan                               |
| reviewer          | opus             | high    | Critical review of a draft plan for clarity and risk                     |
| executor          | sonnet           | high    | Focused implementation of a known, scoped task                           |
| explorer          | sonnet           | high    | Finding code and patterns inside the local repo                          |
| researcher        | sonnet           | high    | External docs, library usage, OSS examples, research                     |
| architect         | fable            | xhigh   | Architecture, tradeoffs, stuck debugging, craft review                   |
| build-fixer       | opus             | medium  | Build failures, type errors, toolchain/dep fixes                         |
| viewer            | opus             | medium  | Screenshots, PDFs, diagrams, visual inputs                               |

Scale a delegation by picking the agent whose declared tier and effort fit the work. Pass `model="opus"` only when one delegated task needs more judgment than its agent's tier.

## Workflow

Pipeline: **planner → analyzer → reviewer → user approval → tasks on the task list → `/oh-my-claudeagent:start-work`**, with the analyzer and reviewer for Complex plans.

1. `planner` interviews the user and writes a free-form plan document. When the user wants to understand or research something rather than get a plan, it runs an interview and returns a synthesis, with no plan document.
2. For a Complex plan, `analyzer` gap-analyzes the document.
3. For a Complex plan, `reviewer` reviews the document and the proposed tasks for clarity, verifiability, completeness.
4. **User approves** (ExitPlanMode or confirmation). Only then does the planner create the run's tasks on Claude Code's task list, ending with a `Final verification` task blocked by all the others. The tasks hold the work, and the document holds the why.
5. `/oh-my-claudeagent:start-work` executes the open run end-to-end at depth 0. The main session hands each task in a parallel group to an `executor` and does a fully specified task in a dependent chain itself, reviews each result, completes the tasks itself, and runs a completeness review on the final task before reporting back to the user. Completing the final task is refused until its verdict is logged.

User runs `/oh-my-claudeagent:start-work`. Do not auto-start execution.

## Cross-cutting policy

- **Delegate by size**: when none of the skills above fits, the main session does known changes, quick lookups, and single fixes itself, and routes sizeable, self-contained work to the specialist in the catalog above that is built for it. Each subagent re-establishes context and the main session then re-reads its report, so delegate when the payoff clearly exceeds that overhead.

## Escalation

After 3 failed fixes, escalate to the `architect`.

## Reading outside the project root

Reach for the omca `file_read` MCP tool. `permissions.blockReadsOutsideWorkingDirectories` fences the built-in filesystem surfaces, Read, Grep, Glob and LSP, to the working directories; it does not fence MCP tools, so `file_read` still returns the file when that setting is on.
