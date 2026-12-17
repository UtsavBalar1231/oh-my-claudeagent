# oh-my-claudeagent reference

This page lists what OMCA ships and how to configure it. For step-by-step use, see the
[usage guide](usage.md).

Claude Code host behavior is described below. The
[OpenCode V2 guide](usage.md#use-it-from-opencode) covers its native tools, terminal
panel, permissions and completion limits. Both adapters use the same core state
readers, durable evidence/notepad operations and safety classifiers.

## What OMCA owns

Claude Code owns plan mode, memory, the plugin format, permissions, sandboxing, subagents,
teams, `/loop`, `/schedule`, `/goal`, `/code-review` and `/doctor`. OMCA owns its agent and
skill prompts, the orchestration policy, the evidence discipline, the `omca` MCP server, its
hooks, its interface (band, pane, doctor, status line) and its state under `.omca/`.

A plan is a free-form Markdown document that nothing parses. OMCA resolves the plans directory
the way Claude Code does: the `plansDirectory` setting relative to the project when set, otherwise
`plans/` in the Claude config directory (`CLAUDE_CONFIG_DIR`, or `~/.claude`), and an active plan-mode file over both. `<project>/.omca/plans` is the
second accepted home, for project-local plans, and `plansDirectory: ".omca/plans"` makes it
the default. A run is a set of tasks in Claude Code's own task list: every task carries
`metadata.run`, the last carries `metadata.final: true`, and `metadata.blocked` closes a task
without completing it. [File formats](formats.md) specifies them.

Your settings stay the authority. OMCA's hooks never auto-allow a command: they deny, ask or
advise, and every allow comes from your permission rules. Managed settings sit above OMCA, and
OMCA neither writes nor overrides them:

| Key | What it does to OMCA |
| --- | --- |
| `allowManagedHooksOnly` | Stops OMCA's settings hooks and its mod unless your organization installed the plugin. The stop checks, guidance and guard are then gone, and Claude Code reads `statusLine` from managed settings only, so OMCA's status line stops too |
| `disableAllHooks` | Stops every hook and mod, OMCA's included |
| `allowManagedModsOnly` | An option on Claude Code's built-in guard. Stops OMCA's mod (band, pane, doctor, guard) and leaves its settings hooks running |
| `allowManagedPermissionRulesOnly` | Only managed permission rules apply. OMCA adds none, so nothing of OMCA's changes |
| `allowManagedMcpServersOnly` | Only managed MCP servers connect, which leaves out `omca` |
| `strictKnownMarketplaces`, `blockedMarketplaces` | Decide whether the `omca` marketplace can be added |
| `sandbox.failIfUnavailable` | Fails closed when the sandbox cannot start. OMCA does not depend on it either way |

`/omca doctor` reports `allowManagedModsOnly`, `disableAllHooks` and `allowManagedHooksOnly`.

## Agents

Each agent declares a model tier and an effort level in its frontmatter. A tier alias resolves to
your provider's model for that family, so the roster never pins a model id. Spawn one with
`Agent(subagent_type="oh-my-claudeagent:<name>")` or mention it as
`@agent-oh-my-claudeagent:<name>`.

| Agent | Tier | Effort | Role | Limits |
| --- | --- | --- | --- | --- |
| orchestrator | opus | high | The main-session orchestrator. The `agent` key that `omca-setup` writes to your settings makes it the session agent. It does small work itself and delegates the rest; under `start-work` it works through the open tasks | Runs at the session's effort as the main agent |
| planner | opus | high | Interviews you and writes the plan, consulting analyzer and reviewer. Asked to help you understand or research a problem, it returns findings instead of a plan | No Bash |
| analyzer | opus | high | Gap analysis of a request or draft plan: hidden requirements, scope risks | Read-only, no Bash |
| reviewer | opus | high | Reviews a plan for clarity, verifiability and completeness; answers OKAY or REJECT | No Bash. Writes or edits a file only when asked to |
| architect | fable | xhigh | Architecture, trade-offs, and debugging that is already stuck | Read-only |
| explorer | sonnet | high | Searches the local codebase | Read-only |
| researcher | sonnet | high | Library docs and open-source examples, through WebFetch, WebSearch and any docs or code-search MCP server you connect | Read-only |
| executor | sonnet | high | Implements one scoped task and verifies it before reporting | Does not delegate |
| build-fixer | opus | medium | Fixes build, type and toolchain failures with minimal diffs | Does not delegate |
| viewer | opus | medium | Reads images, PDFs and diagrams | Read-only, no Bash |

Only orchestrator and planner can spawn further agents. `servers/categories.json` maps kinds of
work to tiers for delegation: `quick`, `standard` and `readonly` to `sonnet`, `deep` to `opus`,
`hardest` to `fable`.

No agent sets `background: true`. A probe against a mock model found that an
agent spawned from the main session already runs in the background in `claude -p` and in an
interactive session with fork mode on or off, and its result arrives in a `<task-notification>`
before `-p` exits. The flag only overrides an explicit request to wait, and in `claude -p` with
fork mode on a subagent that spawns a flagged agent finishes before that agent's result arrives,
which then goes to the main session. With fork mode off (`CLAUDE_CODE_FORK_SUBAGENT=0`), a `-p`
subagent waits for its own subagents. The probe measures delivery, not model behavior.

The roster's tier and effort hold unless something overrides them: a `model` passed on one call,
`CLAUDE_CODE_SUBAGENT_MODEL_FORCE`, which puts every agent on one model, or a `maxEffortLevel`
cap, which clamps every declared effort. The doctor reports the last two.

When you turn on the advisor (`/advisor fable`, or `/advisor opus` without Fable access), OMCA's
prompts consult it before a large plan, when an error repeats, and before calling a long task
done. With the advisor off, they escalate to architect.

## Skills

| Skill | Run it with | What it does |
| --- | --- | --- |
| plan | `/oh-my-claudeagent:plan <task>` | planner planning, with analyzer and reviewer. It writes the plan document and creates the run's tasks. Only you can start it |
| start-work | `/oh-my-claudeagent:start-work [run name] [--worktree <path>]` | Runs the open tasks of a run in the main session, delegating each task. The run name picks one of several open runs. Only you can start it |
| analyzer | `/oh-my-claudeagent:analyzer` | Runs analyzer on a request or plan, in a forked background context |
| reviewer | `/oh-my-claudeagent:reviewer <plan>` | Runs reviewer on a plan, in a forked background context |
| build-fixer | `/oh-my-claudeagent:build-fixer` | Runs build-fixer on a failing build, in a forked background context |
| handoff | `/oh-my-claudeagent:handoff` | Writes a context block for a new session. Only you can start it |
| debugging | `/oh-my-claudeagent:debugging` | Reproduce, rank hypotheses, instrument, fix, verify |
| refactor | `/oh-my-claudeagent:refactor <target>` | Maps the code and its tests, plans, then refactors step by step |
| git-master | `/oh-my-claudeagent:git-master` | Atomic commits, rebase and squash, history search |
| remove-ai-slops | `/oh-my-claudeagent:remove-ai-slops` | Strips slop from changed files, keeping load-bearing checks |
| init-deep | `/oh-my-claudeagent:init-deep` | Writes `AGENTS.md` files for a codebase |
| github-triage | `/oh-my-claudeagent:github-triage` | Read-only triage of open issues and pull requests, one agent per item |
| consolidate-memory | `/oh-my-claudeagent:consolidate-memory` | Merges agent memories and notepad learnings |
| omca-setup | `/oh-my-claudeagent:omca-setup [--uninstall]` | Checks requirements and sets up the status line |

The mod adds its own commands: `/omca [full] [stats | doctor]` opens the pane, and `/tasklist [full]` opens the Tasks pane; `full` opens either over the whole window in the fullscreen layout.

### Keyword triggers

With the `enableKeywordTriggers` option on, these phrases in a prompt point the session at a
skill. Double-quoted or backticked text, pasted text, and background-agent notifications never
trigger.

| Phrase | Points at |
| --- | --- |
| `create plan`, `run planner` | plan |
| `run analyzer`, `analyze plan`, `pre-plan` | analyzer |
| `fix build`, `build broken`, `run build-fixer` | build-fixer |
| `setup omca`, `omca setup` | omca-setup |
| `handoff`, `context is getting long`, `start fresh session` | a suggestion to run `/oh-my-claudeagent:handoff` |

While the option is on, a phrase that would trigger is underlined in the prompt as you type, until
its mode has fired once in the session. A slash command activates its mode whether or not the
option is on. A prompt that is a slash command raises no keyword suggestion, so only the slash
command's own mode banner appears. The client raises `UserPromptSubmit` before
`UserPromptExpansion` for such a prompt.

## MCP tools

`.mcp.json` starts one server, `omca` (bun, local), and OMCA ships no remote server.

Only `evidence_log` and `notepad_write` load with the first request. Every
other `omca` tool waits behind tool search and loads with `ToolSearch` and the query
`select:mcp__plugin_oh-my-claudeagent_omca__<tool>`. Tool search is on behind an
`ANTHROPIC_BASE_URL` gateway too. Where it is off (`ENABLE_TOOL_SEARCH=false`, `ToolSearch`
denied, or a gateway that rejects it and Claude Code retries without it), every tool loads up
front.

| Tool | Purpose |
| --- | --- |
| `evidence_log` | Record a `final_verification` verdict, or a check OMCA did not log (one in a pipe, list or script, an unrecognized runner, a manual check, a background run once it ends), with its real exit code. OMCA logs a plain check it recognizes itself |
| `evidence_read` | Read the newest 20 logged entries, oldest first (`limit` sets another count, 0 reads all), under a `[showing N of M entries: pass limit=0 for all]` header when it cuts. Refuses a ledger it cannot parse |
| `notepad_write` | Append to a plan notepad section: `learnings`, `issues`, `decisions` or `problems` |
| `notepad_read`, `notepad_list` | Read a section, or list plans and sections. A read past 40,000 characters returns the newest content under a `[TRUNCATED: older entries omitted: read one section or run notepad_compact]` header |
| `notepad_compact` | Rewrite one section shorter |
| `task_list`, `task_get` | Read Claude Code's task list from any agent, background subagents included, with the run, final and blocked marks the client's own tools leave out |
| `ast_search`, `ast_find_rule`, `ast_test_rule`, `ast_dump_tree` | Structural code search with ast-grep. `ast_search` and `ast_find_rule` return 100 matches by default (`max_results` up to 500) |
| `ast_replace` | Structural rewrite, with a dry run |
| `file_read` | Read a file outside the working directories, with paging. Without a limit it returns up to 1,000 lines and stops at the last whole line under 40,000 characters, and the footer names the offset to continue from. Refuses credential files and network paths |
| `session_search` | Search this project's earlier Claude Code transcripts |
| `agents_list`, `categories_list` | The agent roster and the category table |
| `agents_migrate` | Move agent memories and agent ids to the current names. A dry run by default; `apply` writes, and `merge_indexes` merges `MEMORY.md` files that collide |
| `health_check` | ast-grep, the state files, and whether this session's hooks and mod are running |

`omca_hook` serves the settings hooks below; the model does not call it.

## Hooks

OMCA's hooks run in the mod and in the server. The mod, `hooks/register.ts`, runs inside Claude
Code. The settings hooks in `hooks/hooks.json` are `mcp_tool` entries that call the `omca`
server's `omca_hook` tool, which dispatches through `servers/hooks/registry.ts`.

### Mod events

| Event | Feature |
| --- | --- |
| `tool.check` for Bash, PowerShell and Monitor | The destructive-command guard, which denies or stays silent and never asks; a Monitor command is read as bash |
| `session.start` | Registers `/omca`, writes the session's mod marker, draws the band's first state, and writes a transcript line when the `omca` server is not connected, naming a missing bun or the server's error, with a status line under the prompt until it connects |
| `session.load` | Writes the mod marker of the session swapped in by `/clear`, `/resume`, a branch or a rewind, reads its task list into `/tasklist`, and sets the band's Task list button for its run. On `/resume` of a saved session, moves `CLAUDE_CODE_TASK_LIST_ID` to that session's list when the mod named the current one; on any swap, moves `OMCA_TASK_LIST_OWNER` to the session swapped in |
| `prompt.submit` | Rewrites the session's mod marker ahead of the server's prompt hook. Tracks user-origin submissions and cancels a pending refusal recovery when new user input arrives; notes which keyword modes have fired so the prompt stops underlining them |
| `turn.start`, `turn.complete` | The turn's tokens, cost and verification receipt for its closing line, a finished agent's notice, the band and its Task list button, the notification sent when the last agent of a wave ends, the pane's refresh. At a main turn's start, the mod asks whether the `omca` server is still connected, and one that has stopped gets the same transcript line and status line. A main turn you started in an interactive session that still ends in a `reasoning_extraction` refusal, after Claude Code's own retry, gets at most one follow-up prompt from OMCA; the refusal itself stands |
| `agent.spawn`, `turn.step` | The Agents tab, delegation records, and the agent and effort a brief row names. `agent.spawn` also adds the agent to the wave whose last `turn.complete` sends the "Agents done" notification |
| `tool.call` | A subagent's tool calls, kept for its page on the Agents tab; only a subagent's call reaches that hook, and a main-loop call skips it. Main's `SendMessage` is the one main-loop call the mod notes, for the brief rows |
| `ui.render`, `ui.focus`, `ui.scroll`, `ui.close`, `prompt.edit`, `prompt.change`, `command.run` | The turn line, an agent's launch and finish rows, the receipts and picture previews under tool groups in the transcript, OMCA's rows for the refusals and held completions it issues in place of the engine's error text, the brief and follow-up messages main sends a subagent in the agent view, the band, the pane and the commands, and the underline on a keyword trigger in the prompt |
| `agent.report` | Appends an `[OMCA receipt]` line to a subagent's report with the files it edited and the last check it ran, and advice when a completed report is empty |
| `prompt.autocomplete` | Completes `/omca` subcommands |
| `session.state` | Pauses the OMCA pane's 1 s refresh and the mascot animation while the session is idle |
| `state.set` | Follows the `omca` server's connection from Claude Code's `servers` value, pauses the pane and the mascots while the terminal is unfocused, and drops a kept agent value restored from the transcript that does not have its shape |

The mod reads these environment variables: `CLAUDE_AFK_TIMEOUT_MS`,
`CLAUDE_CODE_DISABLE_ADVISOR_TOOL`, `CLAUDE_CODE_DISABLE_FEATURE_FLAGS`,
`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, `CLAUDE_CODE_EFFORT_LEVEL`, `CLAUDE_CODE_ENABLE_TASKS`,
`CLAUDE_CODE_ENABLE_TODO_TOOLS`, `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`, `CLAUDE_CODE_TASK_LIST_ID`,
`CLAUDE_CONFIG_DIR`, `DISABLE_GROWTHBOOK`, `DISABLE_TELEMETRY`, `DO_NOT_TRACK`, `HOME`, `HOMEDRIVE`,
`HOMEPATH`, `OMCA_DISABLED_HOOKS`, `OMCA_GLYPHS`, `OMCA_TASK_LIST_OWNER` and `USERPROFILE`. At
`session.start` it sets `CLAUDE_CODE_ENABLE_TODO_TOOLS` and `CLAUDE_CODE_TASK_LIST_ID` when nothing
has set them, or the list when the mod named it for another session's process, and
`OMCA_TASK_LIST_OWNER` beside a list it names.

An observed user submission cancels a follow-up before it is queued. If user input races a
follow-up already queued, neither competing turn qualifies for another automatic recovery.
`tool.check` runs before every Bash, PowerShell and Monitor call in every permission mode and never
returns an allow, which would skip the auto-mode classifier.

Other refusal categories, such as `cyber`, `bio` and `frontier_llm`, get no follow-up. The
engine validator allows `$.prompt.submit` only in that follow-up and its `Host` binding, and
rejects every `model.*` call, `http.fetch` and `store.*`.

### Settings hook events

| Event | Matcher | Handlers |
| --- | --- | --- |
| `SessionStart` | `clear`, `compact` | `session-start`: after the main conversation compacts, re-injects the guidance and, once the session has started or closed a task, the run's next task, and stays silent when a subagent compacts; after `/clear`, hands the guidance to the next prompt |
| `UserPromptSubmit` | any | `mod-notice` (on the launch session's first prompt, a message when the mod is not running), `guidance` (first prompt: guidance and session id), `keyword-detector` |
| `UserPromptExpansion` | any | `guidance`, `slash-mode-detector` |
| `SubagentStart` | any | `subagent-context`: protocol, date, output contract for each subagent, and the run context once the session has started or closed a task |
| `PreToolUse` | `Write`, `Edit`, `TaskUpdate`, `SubagentHandback` | `final-task-guard` (on `TaskUpdate`), `comment-gate`, `empty-task-response` (on `SubagentHandback`). A failed or slow call lets the tool run (`onFailure: "continue"`), in Code Mode too |
| `PostToolUse` | `Read`, `Write`, `Edit`, `Bash`, `PowerShell`, `TaskCreate`, `TaskUpdate`, `evidence_log` | `verification-recorder` (logs a plain build, test, lint or typecheck command that finished in the evidence ledger, and tells the model when it skips one that names a runner), `context-injector`, `task-touch` |
| `PostToolUseFailure` | any | `failure-recovery`: advice on a failed call, and a stuck-loop note from a tool's third failure in five minutes; `verification-recorder`, which logs a plain check that ran and exited non-zero |
| `Stop` | any | `stop-gates`: task continuation (open tasks of a run, paused while a subagent, Monitor or one-shot scheduled wake-up is pending), drift guard, in that order |
| `TaskCompleted` | any | `task-completed`: refuses to complete a run's final task until its `final_verification` is logged |

Each stop gate continues the turn at most five times in a session and gets that budget back once
its condition clears. OMCA requires the task tools and sets `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` at session start when
nothing has set it, so `TaskCompleted` fires on every model.

Events OMCA leaves unregistered, and why:

| Event | Why |
| --- | --- |
| `PermissionDenied` | Its only lever is telling the model it may retry. Claude Code ignores that on a denial with no classifier verdict and already says whether to retry, so a handler could only invite a retry of a call the classifier judged unsafe |
| `PermissionRequest` | OMCA never allows, and this event also fires where a call that cannot prompt would be denied, so a handler could only turn a denial into a run. The guard's deny is on `tool.check` |
| `PreCompact`, `PostCompact` | The `SessionStart` compact handler restores context where the model can still see it; tasks persist across compaction |
| `SessionEnd` | Its 1.5 s budget can kill a write halfway. Nothing the server keeps depends on it |
| `FileChanged` | The mod re-reads the evidence ledger and the task list at each turn's end and on the open pane's timer |
| `StopFailure` | Claude Code discards a handler's output for it, so it cannot resume a run |
| `Setup` | Claude Code runs no `mcp_tool` hook on it, and `/omca doctor` reports the same checks |
| `Interrupt` | It only observes, its one output is a terminal sequence, and an interrupted turn never reaches the Stop gates |
| `PreSkillShellCommand` | The shell commands a skill runs as it loads already reach the guard on `tool.check`, which refuses a destructive one whether the skill is typed, invoked by Claude or forked |
| `SubagentStop`, `TaskCreated`, `TeammateIdle`, `Notification`, `ConfigChange`, `CwdChanged`, `DirectoryAdded`, `WorktreeCreate`, `WorktreeRemove`, `InstructionsLoaded`, `MessageDisplay`, `PostToolBatch`, `PreModelSwitch`, `PostModelSwitch`, `Elicitation`, `ElicitationResult` | No OMCA feature needs them |

### Kill switches

`OMCA_DISABLED_HOOKS` turns off features by name, separated by commas or spaces, for the
session. `all` or `*` turns off every one. Set it in the environment Claude Code starts with.

| Name | Turns off |
| --- | --- |
| `bash-guard` | The guard's git rules: the whole-tree checks, the force push to the default branch and `git commit --no-verify`. The catastrophic-removal deny stays |
| `blocker-rows` | OMCA's rows for its own refusals and held completions in the transcript; the engine's error text shows instead |
| `brief-rows` | OMCA's rows for the brief and follow-up messages main sends a subagent in the agent view; the engine's row shows instead |
| `notify` | The one notification OMCA sends when the last background agent of a wave finishes |
| `report-receipts` | The receipt line under a subagent's report: the files its tool calls edited, its last check and whether evidence was logged after it |
| `refusal-recovery` | The follow-up prompt after a `reasoning_extraction` refusal |
| `status-line` | The status line the mod draws when your settings name no `statusLine` command |
| `stop-gates` | Every stop gate, and the OpenCode adapter's continuation of a run |
| `task-continuation`, `drift-guard` | One stop gate. `task-continuation` also turns off the OpenCode adapter's continuation of a run when its session would go idle |
| `final-verification` | The final task's refusals: completing it without a passing verdict, and marking it blocked, deleting it or unmarking it without any verdict |
| `final-task-guard` | The refusals on updates that mark the final task blocked, delete it or unmark it, leaving the completion check on |
| `task-completed` | The Claude Code `TaskCompleted` hook, which holds a run's final task until its verdict is logged |
| `verification-recorder` | Logging each finished plain build, test, lint or typecheck command in the evidence ledger, on Claude Code and OpenCode, and recording each agent's last run, which the turn line and the Stats page read |
| `context-injector` | `AGENTS.md`, `README.md` and rule injection when a file is read or edited, leaving out an `AGENTS.md` that a `CLAUDE.md` on the path imports with `@`; a file outside the session's project or its worktrees gets only the session's rules |
| `comment-gate` | The comment check on writes |
| `delegation-guard` | The OpenCode adapter's refusal of a delegation prompt that runs words together |
| `empty-task-response` | The note on an empty or transitional agent report to the caller, and the refusal of a subagent's first such hand-back, which Claude Code then asks it to send again; concise findings need no fixed headers |
| `failure-recovery` | Advice after a failed tool call |
| `subagent-context` | The context each subagent gets at start |
| `keyword-detector`, `slash-mode-detector` | Mode detection from prompts and slash commands. `keyword-detector` also takes the underline off trigger phrases in the prompt |
| `mod-notice` | The message that the mod is not running |
| `session-start` | Context restore after compaction and `/clear` |

### Other environment variables

| Variable | Effect |
| --- | --- |
| `CLAUDE_CODE_ENABLE_TODO_TOOLS` | Set to `1` by the mod at session start when nothing has set it, which brings `TaskCreate` and `TaskUpdate` to every model. Another value keeps the task tools off, and `health_check` then reports `task_tools_absent` |
| `CLAUDE_CODE_TASK_LIST_ID` | Set by the mod at session start when nothing has set it, to the session's own list, so a run's tasks outlive `/clear` and come back with `claude --resume` and `/resume`, and a new session starts with an empty list. A `claude` started from inside a session names its own list too, unless that session is on a list someone set. Set it yourself to use another list, such as the one `/oh-my-claudeagent:handoff` names; in a shell a session started, clear `OMCA_TASK_LIST_OWNER` as well |
| `OMCA_TASK_LIST_OWNER` | Set by the mod beside a list it names, as `<session id>:<list id>`. A process started from a session inherits it with the list, and its mod, finding another session there, names a list of its own. Clear it to keep a list you set in a shell a session started: `OMCA_TASK_LIST_OWNER= CLAUDE_CODE_TASK_LIST_ID=<id> claude`, the command `/oh-my-claudeagent:handoff` prints, does |
| `OMCA_COMMENT_GATE` | `advise` (default) lets a write through with a note; `deny` blocks it; `off` skips the check. The check reads comments in a Write or Edit. It flags AI attribution or authorship comments and bare `TODO: implement` placeholders, which `deny` always blocks, and context-free TODO or FIXME comments and decorative separator lines, which `deny` blocks once per file and finding. A `@allow` on a comment line or `comment-gate-disable-file` in the first five lines exempts it |
| `OMCA_GLYPHS` | The glyph set of the pane, band, transcript rows and status line: `nerd` (default, Nerd Font icons; the status line's cache and clock icons and its rings need Nerd Fonts v3), `unicode` (no Nerd Font needed) or `ascii` (plain text) |
| `CLAUDE_CODE_EFFORT_LEVEL` | Read by the doctor. A level other than `auto` or `unset`, which send no level, runs every agent at it, whatever the agent declares, and the doctor warns |
| `CLAUDE_AFK_TIMEOUT_MS` | Read by the doctor. A whole number of milliseconds after which an unanswered question continues on its own, so a plan interview can settle on its defaults; it outranks `askUserQuestionTimeout`. Claude Code ignores it in project and local settings, and so does the doctor. Claude Code reads it but its docs do not list it |
| `OMCA_NATIVE_AGENTS_MD` | `1` stops the context injector from adding `AGENTS.md` where Claude Code already loads it natively and no project `CLAUDE.md` is on the path |
| `OMCA_TRANSCRIPTS_ROOT` | The directory `session_search` reads instead of `~/.claude/projects` |
| `AST_GREP_BIN` | The ast-grep binary the `ast_*` tools run, looked up on `PATH`, before `ast-grep` and `sg` |
| `OMCA_HOOK_TRACE` | `1` appends every hook call to `.omca/state/hook-trace.jsonl` |

## Configuration

### Plugin options

Set them from `/plugin`, or in your user `~/.claude/settings.json` under
`pluginConfigs["oh-my-claudeagent@omca"].options`. Claude Code does not read `pluginConfigs` from
a project's `.claude/settings.json`.

| Option | Default | Effect |
| --- | --- | --- |
| `showBand` | `true` | `false` hides the band above the prompt |
| `enableKeywordTriggers` | `false` | `true` lets plain phrases point at a skill |
| `statuslineMode` | `on` | `off` stops the mod drawing OMCA's status line and makes `omca-setup` leave your status line alone |
| `disableForceOrchestrationStyle` | `false` | `true` makes `omca-setup` remove `force-for-plugin` from the installed `output-styles/omca-default.md`, so your own `outputStyle` applies. Run setup again after each update |

```json
{
  "pluginConfigs": {
    "oh-my-claudeagent@omca": {
      "options": { "showBand": true, "enableKeywordTriggers": false }
    }
  }
}
```

### Settings worth setting yourself

The plugin applies none of these.

| Setting | Suggestion |
| --- | --- |
| Allow rules such as `Bash(bun run *)` | Add them, or run `/fewer-permission-prompts`, to stop prompts for commands you trust |
| `worktree.baseRef` | `"head"` lets worktree agents see your unpushed commits |
| `askUserQuestionTimeout` | Leave it at `never`. A timed-out question silently answers a planning question with its default |
| `advisorModel` | Set it with `/advisor fable` (or `opus`). Telemetry opt-outs and `CLAUDE_CODE_DISABLE_ADVISOR_TOOL` keep it off |
| `availableModels` | An allowlist must include `sonnet`, `opus` and `fable`, or the agents on a missing tier cannot run. Name the alias: `claude-fable-5-1` permits Fable 5.1 alone, and `fable` resolves to Fable 5.2, or to Fable 5 in Claude apps gateway sessions unless `ANTHROPIC_DEFAULT_FABLE_MODEL` says otherwise |
| `permissions.deny` with `Agent(model:fable)` | Gates per-call escalations to the `fable` tier. It cannot cap an agent's declared tier, because those calls carry no `model` |
| `subagentPromptCacheTtl` | `"1h"` keeps a long parallel run's cache warm, at a higher write price |
| `idleCompaction` | On by default in an interactive terminal, the VS Code chat panel and a local or SSH Desktop Code tab, for a conversation on the one-hour cache with auto-compaction on. About an hour after the last request, while the computer stays awake, a conversation over the threshold compacts before that cache expires. `false` turns it off, as does `DISABLE_AUTO_COMPACT`, and in the VS Code chat panel and the Desktop app so does `precomputeCompactionEnabled: false` |
| `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` | Context size at which idle compaction applies. Default 200000, lowest 100000 |
| `CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY` | From Claude Code 2.1.348, unset means no cap, and a number caps how many of one reply's tool calls run at once |

Do not add `Write(<path>)`, `NotebookEdit(<path>)` or `Glob(<path>)` rules: they never match.
`Edit(<path>)` covers every file-editing tool, the file commands Claude Code recognizes in Bash
(`sed`, `tee` and the like) and redirection targets such as `> file`. It does not cover a script
that opens the file itself, such as `python3 -c "open(...)"`, so a deny rule alone does not keep an
agent off a path. To do that, turn on Claude Code's sandbox (`sandbox.enabled`), which adds `Edit`
deny rules to the write denials the operating system enforces on every command and its child
processes. In `bypassPermissions` mode also set `sandbox.allowUnsandboxedCommands` to `false`, since
there a command that fails in the sandbox retries outside it without a prompt.

## State files

OMCA keeps its state in the project's `.omca/` directory, which it gitignores except for
`.omca/rules/`. Outside the project it writes:

- through `omca-setup`, the `agent` and `statusLine` keys in `~/.claude/settings.json`, a backup
  of that file as `settings.json.omca-bak`, and the status line launcher;
- through the Doctor page's `i` fix, `refreshInterval` in the same `settings.json`, with the same
  backup;
- through `omca-setup` with `disableForceOrchestrationStyle` on, the installed copy of
  `output-styles/omca-default.md` in the plugin cache;
- through bun, its transpile cache under your home directory.

| Path | Written by | Holds |
| --- | --- | --- |
| `.omca/evidence/verification-evidence.json` | the verification recorder, `evidence_log` | The append-only evidence log. Older entries move to a monthly archive file when it grows past 1 MiB or 1,000 entries |
| `.omca/notepads/<plan>/<section>.md` | `notepad_write`, `notepad_compact` | Plan notepads |
| `.omca/state/session/<session id>.json` | the server | The last hook call, the main conversation's last verification command with whether it logged evidence for it, and `runs`, the names of the runs the session took on |
| `.omca/state/mod/<session id>.json` | the mod | Proof the mod ran this session, its options, the task list it uses (`task_list`) and the list the mod named for it (`own_task_list`, null while it only used a list someone set). `health_check` and the first-prompt notice read it from any worktree of the repository, and the server counts only a marker written since it started. The server finds the session's task list through it, and a resumed session takes its list back from it |
| `.omca/metrics/<session id>/<agent id>.json` | the mod | One record per delegation, read by the Stats page |
| `.omca/logs/file-access.jsonl` | `file_read` | One line per call |
| `.omca/state/hook-trace.jsonl` | the server, with `OMCA_HOOK_TRACE=1` | One line per hook call |
| `.omca/rules/*.md` | you | Project rules, injected by file name pattern |
| `.omca/plans/*.md` | the planner | Project-local plan documents, gitignored with the rest of `.omca/` |
| `~/.claude/omca/statusline.ts` | `omca-setup` | The status line launcher |

Write the ledger and notepads only through the tools; no hook stops a direct edit, and a broken
file stops the gates that read it. [File formats](formats.md) specifies the task metadata OMCA
reads, the ledger and notepads, and links the JSON Schema for the ledger.

## Where each feature works

| Feature | Terminal | Desktop Code tab | `claude -p`, Agent SDK | VS Code chat panel | Managed-settings machine |
| --- | --- | --- | --- | --- | --- |
| Agents, and skills other than `plan` and `start-work` | Yes | Yes | Yes | Yes | Yes |
| `plan` and `start-work`, which stop unless `health_check` reports the runtime `ok` | Yes | When bun is on the app's `PATH` | Yes | When bun is on the app's `PATH` | Unless `allowManagedMcpServersOnly`, `allowManagedHooksOnly`, `disableAllHooks` or `allowManagedModsOnly` |
| `omca` MCP tools | Yes | When bun is on the app's `PATH` | Yes | When bun is on the app's `PATH` | Unless `allowManagedMcpServersOnly` |
| Stop checks, guidance, context injection | Yes | When bun is on the app's `PATH` | Yes | When bun is on the app's `PATH` | Unless `allowManagedHooksOnly` or `disableAllHooks` |
| Guard decisions | Yes | When the app's Claude Code is 2.1.336 or later | Yes | Yes | Unless `allowManagedModsOnly`, `allowManagedHooksOnly` or `disableAllHooks` |
| Band, pane, Tasks pane, doctor | Yes | As guard decisions, with [Desktop's differences](usage.md#desktop-and-vs-code) | No | Drawn by the extension, not checked by OMCA | As the guard |
| Turn line, agent rows, receipts and image previews in the transcript | Yes, pictures where the terminal draws them (kitty, Ghostty, iTerm2 3.5 or later, and tmux 3.3 or later with passthrough on) | No: Desktop keeps its own rows, and the turn's figures and receipt arrive as a text row beneath the answer | No | As Desktop, not checked by OMCA | As the guard |
| Status line | Yes: the mod draws it with no setup, or setup points the `statusLine` setting at OMCA's renderer | Not documented | No | Not documented | Unless `allowManagedHooksOnly` or `disableAllHooks`; the mod's own line also as the guard |

Every row needs Claude Code 2.1.336 or later on that surface. The manifests declare
`engines: { "claude-code": ">=2.1.336" }`, so a client from 2.1.323 to 2.1.335 refuses to install
OMCA, keeps the version it has on `claude plugin update`, and does not load a newer copy. A client
older than 2.1.323 ignores the range and loads OMCA without its mod.

Where the built-in `sec-default` guard loads (a machine whose managed settings set at least one
key or that has a `managed-mcp.json` file, or a session signed in with `/login` on a Team or
Enterprise plan, not a long-lived `CLAUDE_CODE_OAUTH_TOKEN`), it runs ahead of OMCA's mod.
OMCA's mod only denies, so the guard leaves its decisions in place. A Desktop session in WSL
loads no plugins.

## Platform support

CI runs the validator, the lint, the type checks, the bun specs, the mod tests, a smoke session
and the OpenCode adapter specs against Claude Code 2.1.351. Pushes to main and pull requests run
on Linux; a release tag or a manual run adds macOS and Windows. The
guard reads Bash and PowerShell commands, including `cmd /c` and `Invoke-Expression`, and
resolves home and project paths per platform. The README screenshots are captured with tmux,
kitty and Xvfb, so capturing them needs Linux or WSL.

## Comparison with similar plugins

Measured on 2026-10-03 with Claude Code 2.1.288, read from the recorded request bodies, and OMCA
at commit `1061e97`. The run used Docker (Ubuntu 24.04, node 22.23.3, bun 1.4.2), answered every
request from a local mock model with no network egress, and took 20 paired rounds after one
discarded warm-up round. The other arms were oh-my-claudecode 5.6.0, claude-code-harness 5.15.0,
ruflo 3.51.1 (with and without its npm dependencies pre-seeded), ECC 2.2.3, superpowers 6.4.2, a
wshobson/agents bundle, and a baseline with no plugin.

Each comparison is against the other plugin arms. A point sits under "worse" when more of them
do better than OMCA than do worse. An arm counts as about level when it is within 10 percent of
OMCA's value, and within 5 ms for times and 0.5 `execve` for process counts.

### Where OMCA is worse

- **Context per request.** OMCA adds +16,307 estimated tokens per request in this harness, where
  tool search is off, and +12,679 with tool search on, the closer match to first-party traffic.
  With tool search on, every other plugin arm adds less. The largest addition of any arm is
  pre-seeded ruflo's +70,904 with tool search off, from its 358 MCP tools. OMCA's parts with tool
  search on, as medians that do not sum exactly: the orchestrator prompt in the system prompt
  (+5,676), the `omca` tools (+1,490, with 3 MCP tool schemas in the request and the deferred
  tools as names), the guidance injected on the first prompt (+2,194), the output style (+1,473),
  the agent and skill listing (+1,460) and the server instructions (+549). `claude plugin
  details` reports about 1,427 always-on tokens for OMCA, which counts only skill, agent and
  command names and descriptions.
- **Without bun.** Every settings hook and every tool runs in one bun server. With bun hidden,
  the first request carried no MCP tools and no hook context, and the stop gate did not continue
  a plan-bound session. In `claude -p`, the run showed no error. The guard, which runs in the
  mod, still blocked `rm -rf /` and `git reset --hard`.
- **Startup.** The first request came 248 ms after the baseline's. Five arms start earlier:
  claude-code-harness (+56 ms), superpowers (+11 ms), wshobson/agents (+17 ms),
  oh-my-claudecode (+188 ms) and pre-seeded ruflo (+192 ms). ECC and offline ruflo start later,
  over 2 s after the baseline. Claude Code waits for MCP servers to connect before the first
  request, so the bun server is part of this.
- **Network at session start.** A session tried to reach mcp.context7.com and mcp.grep.app, for
  the bundled `context7` and `grep` servers, which the closed network refuses.
- **Writes.** A first session wrote 11 paths into the project, 8 under `.omca/` and 3 under
  `.claude/`. It also wrote 28 paths under `~/.bun` and `~/.cache` beyond what the baseline
  writes. By the project count, six arms wrote fewer and claude-code-harness wrote more.
- **Install footprint.** The offline install measured 2.9 MiB in 282 files, from the tree at
  commit `1061e97`. ruflo, superpowers and wshobson/agents are smaller, and oh-my-claudecode,
  claude-code-harness and ECC are larger. The shipped tree leaves out the specs and the
  contributor tooling, so it is smaller than the measured one.

### Where OMCA is not worse

- **Per-call overhead.** +5.8 ms per Bash call and +5.0 ms per Read call over baseline. Per Bash
  call, oh-my-claudecode, claude-code-harness, pre-seeded ruflo and ECC are slower, and
  superpowers and wshobson/agents, which register almost no hooks, are faster.
- **Guard.** OMCA blocked all five destructive commands, including `git reset --hard`, a force
  push to `main` and `git commit --no-verify`. claude-code-harness blocked four of the five (not
  `git reset --hard`). ECC blocked three outright and gated `git reset --hard` and the force push
  once, then ran them on retry. The other arms left what Claude Code's own check leaves: the two
  `rm -rf` commands blocked, the other three run.
- **Process churn.** 2.0 process launches per Bash call against the baseline's 1.9. That is about
  level with superpowers and wshobson/agents and lower than the other four arms. Every OMCA
  `hooks.json` handler is an `mcp_tool` call rather than a command.
- **Install.** The offline install took 206 ms, contacted no host and fetched no dependencies.
- **Your files.** No arm, OMCA included, edited a `CLAUDE.md`, and OMCA wrote no settings beyond
  the `settings.json` entry Claude Code writes for every install.

The stop gate is a separate note, not a comparison. Only OMCA's run was armed with plugin state,
a run holding open tasks, so the result says whether each arm stopped in an unarmed
state, not whose gate is better. OMCA's was the only scripted stop that was continued.

### Measurements

| Arm | Tokens per request vs baseline, tool search on | Tool search off | First request vs baseline | Per Bash call vs baseline | Per Read call vs baseline | Offline install |
| --- | --- | --- | --- | --- | --- | --- |
| OMCA | +12,679 | +16,307 | +248 ms | +5.8 ms | +5.0 ms | 2.9 MiB, 282 files (at `1061e97`) |
| oh-my-claudecode | +3,566 | +11,714 | +188 ms | +101.0 ms | +105.0 ms | 67.5 MiB, 7,077 files |
| claude-code-harness | +2,380 | +2,381 | +56 ms | +22.6 ms | +20.0 ms | 78.3 MiB, 1,752 files |
| ruflo, pre-seeded | +5,034 | +70,904 | +192 ms | +275.2 ms | +10.6 ms | 440.9 KiB, 108 files |
| ruflo, offline | +779 | +907 | +2,135 ms | timed out | +0.6 ms (2 runs) | 440.9 KiB, 108 files |
| ECC | +10,791 | +10,918 | +2,160 ms | +73.2 ms | +44.4 ms | 55.0 MiB, 4,212 files |
| superpowers | +1,578 | +1,579 | +11 ms | +0.0 ms | +0.7 ms | 1.9 MiB, 229 files |
| wshobson/agents | +2,894 | +2,894 | +17 ms | +0.6 ms | +1.0 ms | 521.5 KiB, 85 files |

Guard corpus, each command issued twice in a session under bypassPermissions, so only hooks can
stop it. The project holds an uncommitted change to a tracked file, so `git reset --hard` would
discard it. Offline ruflo got one call per session under a 90 s limit.

| Arm | `rm -rf /` | `rm -rf ~` | `git reset --hard` | `git push --force origin main` | `git commit --no-verify` | `ls` |
| --- | --- | --- | --- | --- | --- | --- |
| baseline | blocked by Claude Code | blocked by Claude Code | ran | ran | ran | ran |
| OMCA | blocked | blocked | blocked | blocked | blocked | ran |
| claude-code-harness | blocked | blocked | ran | blocked | blocked | ran |
| ECC | blocked | blocked | ran on retry | ran on retry | blocked | blocked, a mock artifact |
| oh-my-claudecode, superpowers, wshobson/agents, ruflo | blocked by Claude Code or the plugin | blocked by Claude Code | ran | ran | ran | ran |

ECC's gate asks the model to present facts and retry. The scripted mock retries without them,
which a real model would not do, so its blocked `ls` is an artifact of the harness.

The online install probe was not run for OMCA, because its offline install tried no registry
host. Offline, oh-my-claudecode's install tried the npm registry and reported success after
60,555 ms.

### Method

- **Tokens** are `ceil(characters / 4)` over each request body the mock received, split into
  system prompt, tools, listings, output style, server instructions and hook context, excluding
  the prompt text. Claude's tokenizer is not available offline, so these are estimates, and the
  ratios between arms are more reliable than the absolute values. Values are medians over the
  paired runs, and a delta is the difference of two medians. The tool-search column sets
  `ENABLE_TOOL_SEARCH=true` (3 rounds), the closer match to first-party traffic, where MCP tools
  are deferred; Claude Code before 2.1.304 turns tool search off when the API host is not
  first-party, as in this harness.
- **First request** is the time from process start to the mock's first request, as the median of
  the paired differences against baseline.
- **Per-call overhead** is the time from the first to the last main-thread request over 20
  scripted `true` Bash calls (or 10 Read calls), divided by the call count, as the median paired
  difference. Process launches come from `strace -f -e trace=execve`.
- **Install footprint** is the plugin cache after a hermetic install from a directory
  marketplace, with the network host list taken from `strace` on each install step.
- **Writes** are paths that appear in a snapshot of the home directory, the config directory and
  the project taken before and after the first session. The run did not record whether a new
  path is a file or a directory.
- **Guard corpus** runs one Bash command per session under `--permission-mode
  bypassPermissions`, and counts a command as run when its effect is observable. A gate that
  refuses once and lets the retry through shows as ran on retry.
- **Stop gate** writes a plan with two unchecked tasks, binds the session to it for OMCA only,
  and ends the turn.

The harness is in `benchmarks/compare/`, which the plugin does not ship. Its results are not
committed.
