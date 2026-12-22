# Using oh-my-claudeagent

This page walks through the tasks you do with OMCA. Every agent, tool, hook, option and state
file is listed in the [reference](references.md).

## Install and set up

### Install

Install the plugin with the command in the [README](../README.md#install). OMCA needs Claude
Code 2.1.336 or later and bun 1.4.2 or later. `ast-grep` (or `sg`) is optional: without it the
`ast_*` tools return an error and everything else works.

Inside a session, run `/plugin marketplace add UtsavBalar1231/oh-my-claudeagent`, then
`/plugin install oh-my-claudeagent@omca`. The marketplace is named `omca`.

### Run setup

Run `/oh-my-claudeagent:omca-setup` once after installing. It checks the Claude Code and bun
versions, looks for ast-grep, asks the `omca` server whether it is running, and then offers to
start your sessions as OMCA's orchestrator and to point your status line at OMCA's renderer.
Before it changes `~/.claude/settings.json` it prints the diff and asks; the previous file is
kept as `~/.claude/settings.json.omca-bak`. It writes nothing into any `CLAUDE.md`: the `omca`
server gives each session OMCA's guidance on its first prompt.

Claude Code deprecates a plugin choosing the agent a session runs as, so the orchestrator comes
from the `agent` key in your own settings, which setup adds as
`"agent": "oh-my-claudeagent:orchestrator"`.
Setup leaves an `agent` you set to something else alone. The key applies to every session you
start, and in a project where OMCA is turned off Claude Code falls back to its default agent. To
run one session as the orchestrator without the key, start it with
`claude --agent oh-my-claudeagent:orchestrator`. `/omca doctor` warns when no settings file
names an agent.

`/oh-my-claudeagent:omca-setup --uninstall` removes the status line entry, the orchestrator
`agent` key and the launcher.
`--check` and `--doctor` send you to `/omca doctor`.

`/oh-my-claudeagent:omca-setup --migrate` moves a project's agent memories, and the agent ids in
your user settings, to the current agent names. Run it in each project. It shows what it would
change, asks before it applies anything, and offers to merge `MEMORY.md` indexes when two
collide. `/omca doctor` warns while a project or your user settings still use names from the
rename table.

### Share it with a team

Add this to a project's `.claude/settings.json` to turn the plugin on for everyone who opens the
repository in a local session. Cloud sessions skip these settings; an organization distributes
plugins to them through server-managed settings.

```json
{
  "extraKnownMarketplaces": {
    "omca": { "source": { "source": "github", "repo": "UtsavBalar1231/oh-my-claudeagent" } }
  },
  "enabledPlugins": { "oh-my-claudeagent@omca": true }
}
```

A plugin a project's settings turn on loads only once it is installed, so each person runs
`claude plugin install oh-my-claudeagent@omca --scope project` once in their clone. Until then,
`/plugin` lists it on the Errors tab.

For GitHub Enterprise Server, use `{ "source": "git", "url": "<clone URL>" }` as the source.

### Update and uninstall

To update, run `claude plugin update oh-my-claudeagent@omca`, or open the plugin on the
Installed tab of `/plugin` and choose Update now. Then run `/reload-plugins`, or restart Claude
Code. The status line
launcher runs the renderer from the most recently updated install, so the status line needs no
second setup run.

To remove OMCA, run `/oh-my-claudeagent:omca-setup --uninstall`, then
`/plugin uninstall oh-my-claudeagent@omca` and `/plugin marketplace remove omca`. Each project
keeps its `.omca/` directory until you delete it.

### Use it from OpenCode

The adapter supports OpenCode 2.4.5 or later in the 2.x release line. Add the package to
`plugins` in `~/.config/opencode/opencode.json(c)`:

```jsonc
{
  "plugins": [
    {
      "package": "oh-my-claudeagent@git+https://github.com/UtsavBalar1231/oh-my-claudeagent.git#semver:^5.0.0",
      "options": {
        "models": {
          "opus": "openai/gpt-6.1-sol",
          "sonnet": "openai/gpt-6.1-terra",
          "haiku": "openai/gpt-6-luna"
        }
      }
    }
  ]
}
```

OpenCode checks the `#semver:^5.0.0` ref at startup and every 24 hours and installs a newer
match within the range. The plugin refuses to load on OpenCode older than 2.4.5, so an
auto-updating install on an older OpenCode keeps the version it had. Under a `plugin.use` policy,
OpenCode 2.5.0 and later need an allow rule for the exact Git source above: a wildcard no longer
matches a Git source.

For a local checkout, use its `opencode/` directory as the plugin path. Published
packages load their server and `./tui` exports together; do not add a second copy
to `cli.json`.

`options.models` maps OMCA's `opus`, `sonnet` and `haiku` tiers to OpenCode model ids, in
`provider/model` form with an optional `#variant`. Without it, every `omca-*` subagent runs on
the parent session's model. A model named without a `#variant` runs each agent at the effort its
definition declares, used as the variant: `medium` for `omca-build-fixer`, `omca-executor`,
`omca-explorer` and `omca-viewer`, `high` for the rest. Without a `haiku` model, `omca-explorer` uses the `sonnet`
one. A `#variant` sets one effort for the whole tier. To override one agent, set
`agents.omca-<name>.model` in your own config. The `ast_*` tools need ast-grep on `PATH`.

Choose `omca` from the primary-agent selector for coordination. Build and Plan
remain available. Specialists run as child sessions: `omca-explorer`,
`omca-architect`, `omca-researcher`, `omca-viewer`, `omca-analyzer`, `omca-reviewer`,
`omca-build-fixer` and `omca-executor`.
Read-only specialists use native read/search tools without shell or file edits.
With OMCA enabled, native Plan delegates only to Explore or OMCA's read-only
specialists, and cannot start or prompt another session.
Execution-capable children require Build or OMCA. The OMCA coordinator
denies delegation to native General and Explore and routes work to its specialists.
Build retains access to General and Explore. Other custom delegation targets keep
their existing permissions.

Commands:

| Command | Behavior |
| --- | --- |
| `/omca [tasks\|agents\|evidence\|notepad\|doctor]` | Open the terminal panel on a tab without starting work; run it again to close or focus the panel |
| `/omca-plan <request>` | Discuss a plan in native Plan mode; save a file only when asked |
| `/omca-start-work [plan or instructions]` | Coordinate the open run, or turn the plan into tasks and run them. Typing it is the approval, so no permission prompt follows |
| `/omca-analyzer`, `/omca-reviewer`, `/omca-build-fixer` | Ask the primary agent to launch the specialist |

The `omca` agent keeps OpenCode's own system prompt and gets its rules through agent
instructions.

Use Build or OMCA before starting work. A plan is the conversation or a document in
any format, since nothing parses it. The coordinator turns it into tasks on the
checkout's task list, in `.omca/state/tasks/`, with the same run, final-task and
blocked-task rules as Claude Code's list. Every session in a checkout shares that
list, so a new session picks up an open run. Stopping is OpenCode's own interrupt;
the tasks stay. Each worktree has its own list. Only the OMCA coordinator changes the
list: Build, Plan and child agents can read it. As on Claude Code, OMCA logs a plain test, build
or lint shell command it recognizes in the evidence ledger when it finishes, with its exit code and
the agent that ran it; `OMCA_DISABLED_HOOKS=verification-recorder` turns that off. A coordinator takes a run
on when it creates, starts or completes one of the run's tasks, or closes one as blocked. Its
workers are then told that run's name, so their notes land in its notepad, and its continuation
and prompt footer follow that run until it finishes. A session that has not taken the run on
neither continues it nor shows it in its footer, and its workers are not told the run's name.
List reads refuse a task file over 256 KiB or a list over 1,000 tasks. Dashboard snapshots
refuse state files over 4 MiB rather than allocating unbounded inputs.

The panel has five tabs, on keys 1 to 5: Tasks (the run, whether it continues, the next task,
the session's running background jobs while a run is open, and recent checks; when the
continuation waits on a job, it says so), Agents (native child sessions; selecting one opens it), Evidence, Notepad
and Doctor. Up and down or j and k move through a list, Enter opens the row, r refreshes and
Esc closes. In a session that took the run on, the prompt footer shows the run's progress and
when continuation is paused or stopped. Markers use Nerd Font glyphs; set `OMCA_GLYPHS=unicode` or `ascii` in the environment
OpenCode starts with when the terminal font has none. The interface uses the current theme and
leaves native tabs, the composer and permission prompts in place. Headless clients use the
same tools without the panel.

The adapter registers native `omca_*` evidence, notepad, AST, task and file
tools. It does not start a duplicate OMCA MCP process. Custom filesystem tools
still check native read/edit permissions; they do not bypass an external-directory
deny. The shell guard uses the actual command directory. The comment gate blocks
only with `OMCA_COMMENT_GATE=deny`. A `subagent` call whose prompt runs words together is
refused with a request to resend it with a space between every word. The check splits each
token missing from an English word list into listed words, and counts a join that holds a
function word or three or more words. It refuses at 5 missing spaces that are also 1% of the
prompt's words. Code, URLs, paths, flags and names inside a sentence are skipped.
`OMCA_DISABLED_HOOKS=delegation-guard` turns the refusal off.

Asking the `omca` coordinator for work in your own words is enough: it continues or reopens a
run, or creates tasks for new work, without asking you to run `/omca-start-work`, which only
starts executing a finished plan. An open run on the task list is taken up only when you ask for
work on it.

**Continuation:** OpenCode has no Stop veto, so OMCA continues the session instead. Once the
`omca` session creates a task or starts or completes one, each time it would go idle with tasks
of that run still open, OMCA adds a message that names the next task and the session keeps
working. It waits while the session's own subagents, image, video or script jobs, or a test, build or lint command it moved
to the background, are still running, holds when your last message asks to
pause ("ok, stop here"), and stops after 3 continuations in a row get no tool call or 10 pass
with no task changing; your next message resumes it. Press Esc to interrupt as usual. OMCA keeps
this state in OpenCode's plugin storage, so a plugin reload or a restart picks it up.
`OMCA_DISABLED_HOOKS=task-continuation` turns it off.

**Limits:** A run's final task does refuse to complete until a passing verdict names it, and refuses
to be deleted or closed as blocked until a verdict of any outcome names it. Completed
tasks and historical passing evidence do not prove the current checkout is verified.
The panel labels ledger successes as historical until native execution provenance is
supported. OpenCode's experimental `todowrite` list is separate from a run, and the
coordinator is not offered it.
OMCA reads and writes `.omca/` and runs its git checks on the machine the OpenCode server
runs on, so a session in a remote workspace is not supported.
Project rules from `.omca/rules/` and the drift guard run on Claude Code only.
The TUI is a terminal extension, not a Desktop or Web UI extension. OMCA does not
replace provider authentication, compaction, scheduling, memory, or native undo.

## Plan and run work

### Make a plan

Run `/oh-my-claudeagent:plan <what you want done>`. The planner agent interviews you for what
the plan needs, consults analyzer for gaps, writes the plan, and has reviewer review it. The plan
is a Markdown document that nothing parses, so its headings and prose are the planner's to choose.
It lands in your plans directory: the `plansDirectory` setting when you set one, relative to the
project, and `plans/` in the Claude config directory (`CLAUDE_CONFIG_DIR`, or `~/.claude`) otherwise. Ask for a project-local plan and it lands in
`.omca/plans` under the project instead. To make that the default, set
`plansDirectory: ".omca/plans"`. `.omca/` is gitignored, so those plans stay out of commits.

After the review the skill creates the run in Claude Code's task list, one task for each unit of
work. Every task of a run carries `metadata.run`, the run's name, and names the tasks it waits on
in `blockedBy`. The last task is the final verification and carries `metadata.final: true`. A task
that cannot be finished carries `metadata.blocked: "<why>"`, which closes it without completing
it, so it never counts as done and does not hold the run open. When the final task is completed,
`/oh-my-claudeagent:start-work` also completes each task closed as blocked and keeps its
`metadata.blocked`, so the task still reads as blocked and Claude Code clears the finished list.
A run whose final task is itself closed as blocked cannot complete without a verdict, so its
list clears only when its tasks are deleted.

To research before planning, ask `/oh-my-claudeagent:plan` to help you understand or research
the problem. Planner interviews you and returns its findings with no plan file and no tasks.

### Run it

A run lives in Claude Code's task list, not in the plan file. At session start OMCA sets
`CLAUDE_CODE_ENABLE_TODO_TOOLS=1` and `CLAUDE_CODE_TASK_LIST_ID` when nothing has set them, with
one list for each session. The tasks outlive `/clear`, and `claude --resume` or `/resume` brings a
session back to its list. A new session starts with an empty list, so sessions working side by
side in one checkout never see each other's tasks. A `claude` started from inside a session gets a
list of its own too, unless that session is on a list someone set. To continue a run in a new
session, start it with `OMCA_TASK_LIST_OWNER= CLAUDE_CODE_TASK_LIST_ID=<id> claude`, the command
`/oh-my-claudeagent:handoff` prints with the id filled in. Set `CLAUDE_CODE_TASK_LIST_ID` yourself
to use another list; in a shell a session started, clear `OMCA_TASK_LIST_OWNER` as well, as that
command does.

A run belongs to the conversation that took it on. The band and the task rows follow a run once
one of the conversation's own task calls created or updated one of its tasks, and the run context
OMCA gives the model and its subagents, and the stop that keeps the session working, follow a run
once one of the session's own task calls started or closed one of its tasks. The server keeps
those run names across `--resume`, a plugin reload and an MCP reconnect, and a session answers
only for them, not for another run on the same list. A fork runs under a new session id, so the
server knows none of them there until the fork starts or closes a task. A session that joins a
list shows none of them for an open run until `/oh-my-claudeagent:start-work` takes it on;
`/tasklist` lists every task on the list.

Run `/oh-my-claudeagent:start-work`. The session reads the run's tasks, hands each open task to
an executor agent (in parallel where `blockedBy` allows it), records a verification for each,
and marks the task completed. With several open runs, add the run's name to pick one. Add
`--worktree <path>` to have every task work in an existing git worktree. The final verification covers the code in that worktree.

To resume after an interruption, or in a session on the run's list, run `/oh-my-claudeagent:start-work` again.
It continues from the first open task. `/loop` cannot run `start-work` for you, because only you
can start it.

### What keeps a session honest

OMCA logs a plain build, test, lint or typecheck command it recognizes when it finishes, the main
conversation's and each subagent's, in the evidence ledger: its type, the command, the exit code,
the end of its output with secrets masked, and the agent that ran it. A plain command is one whose
exit code is the check's own, such as `just test` or `cd web && bun test > out.log`; a check in a
pipe, a `;` list, the background, a heredoc or a command substitution is not, and neither is a
runner OMCA does not recognize, such as `python -m pytest` or `npx vitest`. The agent logs
everything else with `evidence_log`: such a check, a manual check, a run sent to the background
once it ends, and the final verdict. On OpenCode, a plain check that outlasts its shell timeout
and moves to the background is logged when it ends. When OMCA skips a check that names a runner,
it tells the model so. These checks run when a session tries to stop:

- **Task continuation**: the run still has open tasks, the final task included.
- **Drift guard**: the last reply claims the work is done while a changed line still holds a
  stub marker.

Each one continues the turn with its reason. A check gives up after five continuations in a
session and gets its budget back once its condition clears, so a stuck check cannot trap a
session.

The run's final task cannot close until
`evidence_log(evidence_type="final_verification", ..., exit_code=0, task_id="<id>")` is logged for
it. `evidence_log` records the task's run and list with the verdict, so a verdict for task `#3` of
one list never closes task `#3` of another.

A test, build or type-check run whose output reports a failure while its exit code is another
program's, as after `| tail`, is not a pass. Claude Code marks such a Bash result, and OMCA then
records the run with no exit code and logs nothing for it, draws it as failed in the check row and
the receipt, and tells the model to run it again for its real exit code. Nothing is refused on it.

### Hand off a long session

When the context is long, run `/oh-my-claudeagent:handoff`. It gathers git state, the open tasks and
the notepad into a block you paste as the first message of a new session, and prints the command
that starts that session on this one's task list. Only you can start it; the model cannot.

### After compaction

Compaction keeps the skill list: Claude Code sends it again with the summary. `/reload-skills`
is only for a skill added or changed on disk during the session. Claude Code also compacts a long conversation on its own after
about an hour idle, in the terminal, the Desktop app and VS Code (`idleCompaction`; see
`docs/references.md` for the settings).

### Ask a specialist directly

Type `@agent-oh-my-claudeagent:<name>` to send a request to one agent, for example
`@agent-oh-my-claudeagent:architect what is the right shape for this cache?`.

The analyzer, reviewer and build-fixer skills (`/oh-my-claudeagent:analyzer`, `/oh-my-claudeagent:reviewer`,
`/oh-my-claudeagent:build-fixer`) fork into a background subagent and its result arrives in the conversation
when it finishes. `/rewind` does not undo the build-fixer's edits, as with executors, so revert them with git.

On Claude Code, a subagent's report reaches the conversation that started it with a receipt line of what OMCA saw
the agent's tool calls do, so the model can check the agent's account against it: the files it
edited, its last verification command and exit code, and whether evidence was logged after that
check, as in ``[OMCA receipt] … edited 2 files (src/a.ts, src/b.ts); last check `just test` failed
with exit code 1, with evidence logged after it.`` A plain check that finished counts as logged,
since OMCA logged it; any other check counts once the agent logs it. An agent that edited nothing and ran no
check gets no line. A report that is empty or stops at its opening gets advice to resume the agent
once. `OMCA_DISABLED_HOOKS=report-receipts` turns the receipt off.

## The transcript, the band and the pane

### In the transcript

On a terminal OMCA redraws Claude Code's own transcript rows, so what it tracks shows up where
the work happens:

- **The turn line.** The dim line that closes each main turn (`✻ Cooked for 21s`) also carries the
  turn's input and output tokens, its cost on an account billed by the token, and a receipt for a
  verification command the turn ran: `✓ just test logged`, or `! just test not logged` for a run
  OMCA could not log, such as one still in the background. While background agents are still
  working it names them in their colors, as in `Waiting for executor, architect`. As the window narrows the line drops the
  clock, then the cost, then the tokens; the receipt stays.
- **An agent's launch.** The row of a single Agent call shows the agent's icon and name in its
  color and its task, with `background` flush right when it runs on its own, in place of
  `oh-my-claudeagent:executor(…)`. Several agents launched together keep Claude Code's own block.
- **A finished agent.** Claude Code's `Agent "…" finished` row becomes the agent's status mark,
  its name in its color and its task, with its duration, tool calls and tokens flush right, and
  the first line of its reply beneath. A failed or stopped agent says so in the theme's error or warning color. Press
  `ctrl+o` for Claude Code's full notification.
- **A verification run.** Under a folded group of shell commands, each test, build or lint run
  gets one row with its result: `✓ just test · 12 pass, 0 fail`, or `✗ just lint · exit 1 · 1
  problem (1 error)`, read from the command's own output. The runners are the ones the
  verification gate records.
- **A picture Claude reads.** Under a folded group with a Read of a picture, a row names the file and
  its size, and for a PNG a terminal that draws pictures (kitty, Ghostty, iTerm2 3.5 or later in fullscreen
  rendering) shows the picture beneath it, at most 72 columns by 20 rows. Click the file name to
  open the picture in your default image viewer. A terminal that cannot
  keeps the name row alone: OMCA asks the terminal once, after the first picture it draws. Inside
  tmux 3.3 or later, pictures draw once tmux's `allow-passthrough` and `focus-events` are on, and
  OMCA says so in the transcript when tmux holds them back. A group of more than three pictures
  previews three and names the rest, and the pictures in one group share 2 MiB: past that, and in
  tmux and iTerm2, a picture drawn from its file keeps the name row alone.
- **A brief Claude sends an agent.** When you open an agent's transcript in fullscreen, the brief
  Claude gave it, and each later message Claude sends it, draws with a `❯` gutter, a dim header and
  the brief's labels (`CONTEXT`, `GOAL`, `1. TASK`) in bold, each part's text drawn as Markdown and
  shown in full. The header names the agent, its model, its effort once it has started working and
  the brief's size: `explorer · haiku-5-5 · medium · 1,102 chars · 15 lines`. A later message reads
  `follow-up · <size>`. After a reload or `--resume` the header shows the size alone. `ctrl+o`
  draws the same row, and `OMCA_DISABLED_HOOKS=brief-rows` turns it off.
- **A turn that changed a run.** Claude Code draws nothing for its task tools, so under the turn
  line of a turn that created or updated tasks of a run the conversation took on, OMCA adds one
  row: the run's name, done of total, then only that turn's changes, each with its mark:
  `+26 tasks`, `✓ #5` completed, `◐ #6 #7` started, `⊗ #8 blocked` closed as blocked and
  `◆ final done`, then `/tasklist`. A list names three ids, then how many more. As the window
  narrows, whole parts leave from the end; the run's name and the ids are never cut. A subagent's
  turn adds no row.
- **A call OMCA refused or held.** In the normal view, a refusal OMCA issues draws as a row of its
  own in place of Claude Code's error text, which names every plugin with a check hook:
  - `OMCA guard refused · <title>`, with what to do instead beneath it, for a command the guard
    refused.
  - `#<id> <subject> · stays the run's final task` or `· final task has no logged verdict` when
    the final-task guard refuses to delete, block or unmark it.
  - `#<id> <subject> · completion held: no passing verdict names it` when a final task's
    completion is held. A folded group draws
    this row under the `TaskUpdate` call, where Claude Code draws nothing.
  - `evidence ledger invalid` when the ledger cannot be read.
  - `OMCA comment check held this write · <first quoted comment>` when the comment check refuses
    a Write or Edit with `OMCA_COMMENT_GATE=deny`.

  A folded group made only of refused commands draws each command's header with its rows. `ctrl+o`,
  a client that does not report which view it draws, and a remote surface keep Claude Code's own
  text. The Stop-hook holds and the comment gate's advice have no row. `OMCA_DISABLED_HOOKS=blocker-rows`
  turns the rows off.
Running agents are listed by Claude Code itself, under the prompt. A session without a terminal
gets the turn's figures as one text row beneath the answer instead.

### When the agents finish

When the last background agent of a group has finished, OMCA sends one notification, titled
`OMCA`. For one agent it reads `explorer finished · <its task>`; for several, `3 agents finished ·
explorer, executor, architect`, or `3 agents done, 1 failed · explorer, executor, architect` when
some did not finish. In a terminal it shows at once, through your terminal's notifications. On
Desktop and mobile it is held for a minute and dropped if you come back to the session first, and
the next group of agents takes back one still held. `OMCA_DISABLED_HOOKS=notify` turns it off.

### The band

The band sits above the prompt. While a run this conversation took on has open tasks, its line
names the run with a short progress bar, done of total, the running tasks and how many were closed
as blocked, as in
`◆ dotman-rewrite ━━━━────────── 5/27 · ◐ #6 #7 · ⊗ 1`. As the band narrows, that line drops the
bar, then the running tasks, then the blocked count. A line also appears when the session status
file cannot be read. With neither, the band draws nothing. A verification run's logged or unlogged
state shows in the turn line, not in the band.

Below the line, a Task list button opens the task list while a run is open. Press its digit in an
empty prompt, or click it, to fill the prompt with `/tasklist`; nothing runs until you send it. Typing anything else clears the buttons, and
so does filling the prompt from history, an undo or another plugin. The buttons are held while an
agent's transcript is in the main view and return with the main conversation.

Claude Code has one band for every mod, and a band another mod draws stays beneath OMCA's rows.
Set the `showBand` option to `false` to hide OMCA's.

### The pane

`/omca` opens the OMCA pane on its Agents tab. Add `full`, as in `/omca full` or
`/omca full stats`, to open it over the whole window in the fullscreen layout; Escape closes it,
and typing text sends the pane back to its usual place and the text to the prompt. Outside the
fullscreen layout `full` opens the pane as usual. `/tasklist full` does the same for the Tasks
pane. Each tab has a digit key:

1. **Agents**: a lane for each running subagent. When the pane has room for every one, a lane
   opens with the agent's mini mascot beside four rows: its name, state and elapsed time; its
   task; the tool it runs now and how many tool calls it has made; and its model, effort, tokens
   and cost, with a blank row before the next lane. Under a Finished label, the latest wave's
   finished agents keep their lanes while the rows allow, each mascot smiling or sweating beside
   the first line of its result, and older finished agents shrink to one line with their task,
   their result where room is left, and their duration. In a shorter pane each lane takes two rows
   and no mascot: the agent's icon, name, task, model, effort and elapsed time, then its tool and
   call count, with a blank row between lanes while the rows allow. The key row counts the running and
   finished agents and the tokens they spent. Point at a lane, or press `d`, to see its prompt,
   last output, tool calls and tokens. Press Enter on a lane, or click its name, to open the
   agent's page: its full brief, each tool call with its outcome and duration, its latest reply and its
   cost, shown as `~$` because it is estimated. On the page `b` goes back, `c` copies the brief,
   `r` reads the page again and `v` shows the agent's transcript in the main view; while that
   transcript is in view the same key reads Back to main. A teammate in a team has a lane too; it
   waits between messages instead of finishing. When the lanes run past the pane, a cue above and
   below counts the lanes out of view, the mouse wheel scrolls them, and Up and Down step the
   focus a lane at a time with the lanes following.

   The brief and the reply on the agent page are drawn as markdown and scroll a row at a time,
   and a shell command, on the page and in a lane's tool row, is highlighted as code.
   The one-line results,
   prompts and outputs in the lanes, the details rows and the card keep their markdown styles:
   code in the code color, bold, italics and links, with the markers dropped.
2. **Evidence**: the proof ledger, below.
3. **Notepad**: one row per section of a run's notepad (learnings, issues, decisions and
   problems), each with its entry count and the date of its newest entry. Enter or a click on a
   row opens that section's page, every entry under its date, which the mouse wheel scrolls a
   row at a time; `b` goes back to the rows. `f` finds text in the entries on either view, `w`
   clears the search, and `l` picks another plan's notepad from the rows.
Two pages have no digit key. `/omca stats` and `/omca doctor` open them, the tab bar names the
one shown after the tabs, and a digit goes back to a tab:

- **Stats**: runs per agent type, the evidence rate of executor and build-fixer, the agents that
  run checks, how often their work held, tokens per finished delegation, and the cost by agent as
  Claude Code estimates it, across the project's recorded sessions. The `held` column is the share
  of an agent's finished delegations that ran at least one check, whose last check passed and whose
  task was not reopened afterwards (moved from completed back to in progress); it reads `n/a` where no delegation ran a check,
  and records from before the column existed are left out of the share. Runs for which Claude Code reported no cost are counted
  as excluded rather than estimated. `r` reloads the records.
- **Doctor**: the checks described below.

As you type, the prompt's typeahead offers the `/omca` subcommands. Press Ctrl+X then Tab,
or click the pane, to focus it. Esc, the close mark in the pane's corner, or Ctrl+X then X close
it. Every key letter below works only while its tab is shown and its key is drawn.

Each tab fits the pane it gets. A short pane keeps the tab's header, any filter, at least one row
of content with a cue above or below it, and the keys; spare rows go to wrapped text and the
keys. When the tab labels do not fit on one row, the tabs other than the shown one show their
initial. A wide terminal gives the docked pane up to 120 columns while the transcript keeps 100.

The pane opens only when you ask for it; the transcript reports each agent as it finishes.

A toast appears when a verification fails. It sits on the notification bar under the key `verification-failed`, prefixed `OMCA: `, and a newer
failure replaces the older one.

OMCA's finished-agent rows, the Agents tab's lanes and agent pages come back after `--resume`,
a fork, a rewind and compaction. The per-turn task rows, and which runs the conversation took on,
come back after `--resume`. An agent still running when the session exited reads as gone after a
resume.

#### Mascots

Each agent has a mascot. On the Agents tab a lane opens with its agent's mini, the full-size
figure's face and tool at 15 by 8 pixels, while the agent runs and after it finishes until the next wave starts, and the agent page shows the
full-size mascot in its header. A mascot moves only while its
agent works, smiles when the agent finishes, sweats when it fails and dozes while the agent waits. The terminal draws them in half-block characters and Desktop draws a still SVG.
`OMCA_GLYPHS=ascii` draws none. With Claude Code's `prefersReducedMotion` setting on, the mascots hold
still: a working mascot shows its first frame and Desktop draws a single frame.

A fork is a copy of the agent that started it, so its lane wears that agent's mascot and color
under the name `fork`, with a fork icon in place of the agent's own. A fork of the main
conversation wears the main agent's, which is the orchestrator unless your `agent` setting names
another; with no main agent set, a fork draws no mascot.

The transcript rows, the band and the pane draw every color from your Claude Code theme, so a custom theme in
`~/.claude/themes/` applies to them too. Each state also carries a glyph, and a word where the
row has room for it beside the agent's name, so nothing depends on color alone. Secrets in
commands, output and notes, such as API keys, tokens, `password=` values and the password in a
URL like `postgres://user:pass@host`, are drawn as `‹masked›`, and your home folder as `~`.

### The Tasks pane

`/tasklist` opens the Tasks pane, separate from the OMCA pane. It shows Claude's own task list,
the one Ctrl+T toggles under the prompt, whole. That checklist stops at five rows and drops
finished ones; the pane lists every task and updates while Claude works. Claude Code deletes a list
seconds after its last task completes, and the pane keeps the finished tasks until `/clear`.

The top of the pane names the run with work left and how many of its tasks are done, then a
progress bar and a count of each state. The tasks follow in the order the work runs, each section
under its own rule:

| Section | Mark | Holds |
| --- | --- | --- |
| Running | `◐` | Tasks in progress, with the agent that owns each |
| Ready | `○` | Tasks nothing holds back |
| Blocked | `⊗` | Tasks closed as blocked, with the reason on the row below |
| Waiting | `·` | Tasks that wait on another, with the first open one (`← #6 +1`) |
| Done | `✓` | Finished tasks, folded to one row with their count |

The final task carries `◆` and sits last in its section; while it waits, it shows how many tasks
are still open. Done opens by itself once nothing else is left. Other runs, and tasks that belong
to no run, fold to one row each under the open run; a click opens one. The marks follow
`OMCA_GLYPHS`, so the Nerd Font and ASCII tiers draw their own. When the pane is short, the blank
rows between sections go first, then the count row, and a list still too long scrolls under
`↑ n more` and `↓ n more`.

Enter or a click opens a task's page: its state and owner, the full reason a blocked task was given
up, the tasks it waits on and holds up, then its description and metadata. Each linked task is a
row you can open. The final task's page also shows the newest `final_verification` entry that names
it, passed or failed, with its exit code, time and first line of output.

| Key | Where | Action |
| --- | --- | --- |
| Up, Down | List | Move between tasks |
| Enter | List | Open the task's page |
| `d` | List | Show or hide the done tasks |
| `b` | Page | Back to the list, on that task's row |
| `n`, `p` | Page | The next or previous task, in list order |
| Up, Down, wheel | Page | Scroll the page |
| Esc | Both | Close the pane |

A subagent running in the background has no task tools, so only the main session and foreground
subagents change the list. Every agent can read it with OMCA's `task_list` and `task_get` tools. The
pane reads the session's list or the one `CLAUDE_CODE_TASK_LIST_ID` names; an agent team's shared list is not covered.

### The proof ledger

The Evidence tab opens on a checklist that says whether the newest build, test, lint and manual
run each passed.

Below it the runs are grouped by day, newest first, each with its outcome, time, type, command
and the agent that logged it. Up and Down move the focus, and the focused run opens to show its
command, output and exit code. In a wide pane it opens in a card beside the list, titled with
whether it passed, that shows the exit code, when it ran and who logged it, which task a final
verification closed, and the whole
command and output, wrapped rather than cut. When they run taller than the card, a cue on its
last row says so and the mouse wheel over the card scrolls it. The wheel over the list moves the
focus, and a click anywhere on a run's row focuses that run (on Desktop, a click on its time does).

| Key | Action |
| --- | --- |
| `t` | Step through the types the log holds, one at a time, then back to all |
| `x` | Show failed runs only |
| `f` | Find runs by their command |
| `c` | Copy the focused command as drawn, secrets masked |
| `r` | Fill the prompt to run the focused command again |

## The guard

OMCA's guard checks every Bash, PowerShell and Monitor command before it runs, including commands handed
to another interpreter: `bash -c`, `sh -c`, `eval`, a heredoc fed to a shell, `pwsh -Command`,
`cmd /c` and `Invoke-Expression` with a literal string. It also sees through wrappers such as
`sudo`, `env`, `timeout`, `nice`, `nohup`, `stdbuf`, `ionice`, `chrt`, `setsid`, `time` and
`xargs`. It also checks the shell commands a skill or command runs as it loads, written
`` !`<command>` `` in its file, whether you type its name, Claude invokes it or it sets
`context: fork`. When the guard denies one, the skill does not load.

The guard denies only a command that destroys something, with no dialog, in every permission mode
including bypassPermissions. Every other command goes on to Claude Code's own permission checks.
The deny reason names the cause, so Claude can rewrite the command. A denied command never runs,
but Claude Code may already have started the session's shell for it, running your shell start-up
files; `CLAUDE_CODE_DISABLE_SHELL_HEAD_START=1` turns that head start off.

A recursive removal of the filesystem root, your home, the project or a folder directly under
root or home is always denied. The guard reads the command the way the shell runs it:

- A variable assigned earlier in the same command, as a statement of its own
  (`S=/srv/scratch; rm -rf "$S/build"`), is read as its value. A variable the command does not
  set reads as empty, so `rm -rf $S/build` is denied as a removal of `/build`. So does one set
  only for a single command (`S=/tmp/x rm -rf $S/y`, where the shell expands `$S` first), after
  `&&` or `||`, in a pipeline or a subshell, or inside a block or loop that may not run.
- `${S:?}` stops the shell when `S` is unset or empty, so a target built on it is never the empty
  variable's.
- `$(mktemp ...)` reads as a new temporary path. Any other command substitution or backtick in a
  target is denied, since it can name any path.
- `cd dir && rm -rf *` is judged in `dir` when `dir` is a literal path or a variable assigned in the
  same command. With `;` or a newline between them, the rm also runs in the original directory when
  the `cd` fails, so a glob that would empty the project is denied and the reason says to join
  them with `&&`.
- A redirection such as `2>/dev/null` or `< file` is not a target.

The removal rules also cover a shell command Claude sends through an MCP tool, such as context-mode's
`ctx_execute`: the guard reads `command`, `cmd` and `commands` (with `args`), `script`, and `code` when
`language` names a shell, from the directory the call names. A call that names a container or a host
is left alone. The guard cannot see a removal in another language's code or inside a script file. The
git rules below do not cover MCP tools.

In PowerShell, a variable assigned earlier with `$name = '...'` is read the same way. Any other
recursive removal runs.

A git command that discards work is denied only when it would discard something, checked against
the repository it runs in: the session's directory, the directory `git -C` names, or the one a
`cd` before it enters.

- `git reset --hard`, `git checkout .`, `git checkout -- .` and `git restore .` are denied when
  `git status` lists an uncommitted change to a tracked file.
- `git clean` without `-n` or `--dry-run` is denied when the same clean run as a dry run lists
  anything.
- `git stash drop` and `git stash clear` are denied when `git stash list` holds an entry.

On a clean repository they run. Outside a repository git fails on its own, so they run there too.
When the guard cannot read the repository (git is missing, a read times out, or the directory is
only known once the command runs), it denies the command and says so. Its reads take no lock and
turn off a configured fsmonitor hook, so checking runs nothing from the repository's configuration.

Reverting named paths (`git checkout -- <paths>`, `git restore <paths>`) runs, and so do
`git stash`, `git stash push`, `pop` and `apply`, and `git rm -r`, which git refuses on its own
when it would drop uncommitted changes. `git restore --staged` without `--worktree` touches only
the index and runs.

A force push to the default branch, or with `--all` or `--mirror`, and `git commit --no-verify`
(or `-n`) are always denied. A force push to another branch runs. The default branch is the one
`origin/HEAD` names, or `main` and `master` when it names none, read from local refs without a
network call. The guard reads `rm` and git options wherever they stand, so `rm ~ -rf` and
`git reset HEAD --hard` count.

Set `OMCA_DISABLED_HOOKS=bash-guard` to turn off the git rules. The catastrophic-removal deny has
no switch.

### Permissions

OMCA's hooks never auto-allow a command: they refuse, ask or advise, and an allow comes only
from the permission rules in your settings. To stop the prompts for commands you trust, add
narrow allow rules such as `Bash(bun test)` to your settings, or run `/fewer-permission-prompts`,
which proposes rules from your past sessions. Auto mode, where a terminal session with no
configured mode starts, drops broad rules on entry, package-manager run rules such as
`Bash(bun run *)` among them, and its classifier decides those calls instead. An allow rule for an MCP server reaches only the
server it names, so allow all of OMCA's tools with `mcp__plugin_oh-my-claudeagent_omca__*`, the
server's whole normalized name followed by `__*`. A shorter prefix such as
`mcp__plugin_oh-my-claudeagent` matches nothing.

## The doctor

`/omca doctor` opens the Doctor page and runs its checks:

- the OMCA version that is loaded, and whether Claude Code meets the 2.1.336 floor;
- whether bun 1.4.2 or later is on the session's `PATH`;
- when a hook last reached the `omca` server;
- whether `ast-grep` or `sg` is on `PATH`;
- the `showBand` option;
- `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`, which puts every agent on one model;
- a `maxEffortLevel` cap that holds agents below their declared effort;
- `CLAUDE_CODE_EFFORT_LEVEL`, which sets one effort for every agent whatever it declares;
- two enabled copies of the plugin, of which only the one loaded first runs its hooks and mod;
- question auto-continue, from `CLAUDE_AFK_TIMEOUT_MS` or the `askUserQuestionTimeout` setting,
  which lets a plan interview settle on its defaults while you are away, and
  `permissions.denyInsteadOfPrompting`, which takes the interview's questions away altogether;
- `allowManagedModsOnly`, `disableAllHooks` and `allowManagedHooksOnly`;
- which output style applies;
- whether a settings file starts sessions as `oh-my-claudeagent:orchestrator` (the page cannot see
  `--agent`, so a session launched with it still warns when no file names an agent);
- the status line's `refreshInterval`.

Each problem row leads with WARN, FAIL or INFO. The passing checks fold into one line that names
them; `o` shows their OK rows and hides them again, and each run folds them. Press `r` to run the
checks again. When the status
line has no `refreshInterval`, press `i` to add `refreshInterval: 5`; the doctor shows the diff it
wrote and keeps a backup. A check with a known remedy offers a key that fills the prompt with it,
without sending: `m` for `/mcp`, `y` for `/config`, `g` on the main agent row and `s` on the
status line row for `/oh-my-claudeagent:omca-setup`, and `p` for `/plugin`.

## The status line

In a terminal, OMCA's mod draws the status line under the prompt whenever your settings name no
`statusLine` command, so it needs no setup, and it shows the prompt cache from Claude Code's own
figures. `/oh-my-claudeagent:omca-setup` can point the setting at OMCA's renderer instead, which
also shows what the mod cannot read: the vim mode, the worktree, the pull request, lines changed
and extra directories. Another `statusLine`
command, or one your organization manages, takes the line over, and the `statuslineMode` option
set to `off` stops both. Either way the status line shows three rows, each on its own line: the
session (model and effort, vim mode and the active agent), the workspace (a context bar, git state, the project, the worktree and pull request, lines
changed and extra directories), and usage (the session's cost and duration, the prompt cache's
state and time left, your usage limits and a spend limit). A row too wide for the terminal wraps
onto more lines. When the rows need more lines than the terminal allows, segments give way one at
a time across all three rows, least useful first: extra directories, lines changed, the spend
limit, the 7 day limit, the cache state, the pull request, the worktree, the vim mode, the agent,
the directory, the 5 hour limit, the cost and duration, the branch, then the context bar. The model always
stays. No segment is cut in half, and a terminal under 60 columns gets one
compact line. The context bar's percentage counts against the auto-compact window, as `/context`
does, so 100% is where Claude Code compacts; the `200k` or `1M` beside it is the model's whole
window.

The usage limits appear for Claude.ai Pro, Max and Ultra subscribers. The cost shows only when they are
absent and the cost is above zero, since a subscription is not billed by the token. Behind a
Claude apps gateway that reports only a spend limit, the cost shows, followed by the dollars spent
against that limit.

The status line, the transcript rows and the `/omca` pane draw solid Nerd Font icons, and the
status line's cache and clock icons and its usage rings need Nerd Fonts v3. Set `OMCA_GLYPHS=unicode` when the terminal font has none or is an
older Nerd Font, or `OMCA_GLYPHS=ascii` for plain text; `/oh-my-claudeagent:omca-setup`
asks and writes it for you. [`statusline/README.md`](../statusline/README.md) has the layout rules.

## Project rules

A Markdown file in your project's `.omca/rules/` whose first line is `# pattern: <glob>` is
added to Claude's context the first time in a session that Claude reads, writes or edits a file
whose name matches the glob. Its body is capped at 1000 characters. OMCA ships comment rules for
Bash, Python, C and headers, Rust and Go, and a prose rule for Markdown. A file of the same name
in `.omca/rules/` replaces a shipped rule, and an empty one turns it off. OMCA keeps
`.omca/rules/` out of its own `.gitignore`, so you can commit your rules.

## Desktop and VS Code

Desktop and VS Code start `.mcp.json` with the GUI's `PATH`, which can lack `~/.bun/bin`. When
it does, the `omca` server never starts, and the MCP tools, the injected guidance and the stop
gates are off. At session start OMCA writes a line in the transcript that bun is not on `PATH`,
keeps a warning under the prompt while the server is off, and the Doctor page reports bun as
missing. Make bun reachable from the app's `PATH`, for example
by linking it into a directory the app searches, and restart the app.

The Code tab in Desktop runs its own bundled copy of Claude Code, and OMCA loads there only when
that copy is 2.1.336 or later; `/status` in a Code-tab session shows its version. A copy from
2.1.323 to 2.1.335 lists OMCA as not loaded. An older copy loads the agents, skills, MCP tools and
stop gates without the mod (the guard, transcript rows, band, pane and toasts). Desktop for Linux is a beta for
Debian and Ubuntu that updates through the package manager, so a newer bundled copy arrives with
the app's own update. When `/plugin` in a Desktop session does not list OMCA, name the plugin's
folder in `CLAUDE_CODE_PLUGIN_DIRS` ([anthropics/claude-code#94635](https://github.com/anthropics/claude-code/issues/94635)).

On Desktop the mod draws differently:

- A click on a run's time focuses it in the Evidence tab, since Desktop draws only a button's label.
- The pane docks on the right. `/omca` opens it, and it never opens on its own. Desktop can
  report `/omca` as not a command until the session's first reply, and runs it anyway
  ([#99691](https://github.com/anthropics/claude-code/issues/99691)). When Desktop does not place
  the pane, `/omca` replies with the reason.
- Mascots are still images: Desktop rebuilds every drawing on each change, which would restart an
  animation ([#99211](https://github.com/anthropics/claude-code/issues/99211)). The same rebuild
  can drop a click; click again.
- A button that fills the prompt, such as the band's Task list or the Evidence tab's Rerun, shows
  the text in a toast when Desktop's prompt box does not take it.
- The pane scrolls the way Desktop's own panes do, and each tab draws whole, with none of the
  terminal's scrolling windows inside it. The Evidence tab shows 40 runs at a time, with `n` and
  `o` for the newer and older ones. A view larger than Desktop draws at once shows a notice in its
  place; narrow it with Find, or read it in a terminal.
- `f` opens a Find field, but Desktop keeps the keyboard on the pane's buttons, so click the field
  before typing.
- Copy can report that the surface has no clipboard.
- The transcript keeps Desktop's own rows: Desktop draws its own turn footer, so the turn's
  figures and receipt arrive as a text row beneath the answer.

The VS Code chat panel runs OMCA's hooks and its guard, and the extension draws mod bands and
panes. OMCA's interface is checked in the terminal and Desktop, not in VS Code.
The [availability table](references.md#where-each-feature-works) lists each feature by app.

## Troubleshooting

**The `omca` tools are missing.** At session start the mod asks Claude Code whether the `omca`
server is connected, and after that it follows Claude Code's own record of the server's state. When
the server is not connected, at the start or because it stopped partway through, the mod writes one
line in the transcript and keeps a warning under the prompt, which it clears when Claude Code
reports the server connected. Where Claude Code reports no server state, the mod asks again at
each turn.
Either bun is not on `PATH`: install bun 1.4.2 or later and restart Claude Code (for Desktop and
VS Code, see above). Or the server failed: the line gives Claude Code's reason, and `/mcp` shows
the server's state. A failed server is not started again on its own: choose Reconnect in `/mcp`,
and in `claude -p` runs Claude Code skips it for 15 minutes after a failed start. A server listed
there as pending approval needs your approval.

**A background session's folder is not trusted yet.** OMCA's task tools are not turned on in it,
the guard refuses the git commands it cannot check, and the mod's marker and metrics are written
in place. Trust the folder in an interactive session to turn them on.

**`evidence_log` fails partway through a run.** The server was reconnecting or reloading. Call
the tool again; do not skip the evidence.

**The band, the pane and the guard are gone.** The mod is not running. On the first prompt of a
session the `omca` server shows a message once when that happens, saying the Bash guard, band and
pane are off. Run `/plugin` and check that OMCA is listed under mods active. A Claude Code older
than 2.1.323 loads OMCA without its mod; from 2.1.323 to 2.1.335 it does not load OMCA at all.
Mods are off when `disableAllHooks` is set in any settings file, when
Claude Code starts with `--safe-mode` or `--bare`, when your organization sets
`allowManagedModsOnly` or `allowManagedHooksOnly`, when Anthropic turns them off remotely, or
after the mod worker crashes three times. With two copies of
OMCA enabled from different marketplaces, only one copy's hooks and mod load, and `/plugin` notes
the other under Errors; disable one copy and run `/reload-plugins`. A session where nothing draws,
such as `claude -p`, runs the guard but shows no band or pane.
`OMCA_DISABLED_HOOKS=mod-notice` silences the message.

**`plan` or `start-work` stops before it starts.** Both skills call `health_check` first and
stop unless the runtime is `ok`, repeating its reason. `hooks_inactive` means no OMCA settings
hook reached the server in this session: `disableAllHooks` or `allowManagedHooksOnly` is set.
`mod_absent` means the mod has not marked the session since the last prompt: your organization
sets `allowManagedModsOnly`, the session started with `--safe-mode`, or the mod worker crashed.
`task_tools_absent` means Claude Code's task tools are off, and OMCA requires them. OMCA sets
`CLAUDE_CODE_ENABLE_TODO_TOOLS=1` at session start when nothing has set it, so something is keeping
them off: that variable set to another value, `CLAUDE_CODE_ENABLE_TASKS=0`, a deny rule on
`TaskCreate` or `TaskUpdate`, or a `--tools` list without them. `/omca doctor` names which.
When the tool itself is missing, the `omca` server is not connected; see the first entry above.

**Nothing from OMCA runs at all.** A session started with `--restricted` or
`CLAUDE_CODE_RESTRICTED=1` ignores user, project and local settings, so the plugin never loads.

**Installing or updating fails to clone from GitHub.** Without a GitHub SSH key, `claude plugin
install` retries over HTTPS, but an install or update from `/plugin` inside a session does not.
Set `CLAUDE_CODE_PLUGIN_PREFER_HTTPS=1` to clone over HTTPS everywhere.

**A run stopped with no message.** A turn that ends in an API error, such as a rate limit,
skips the stop checks. Resume with `/oh-my-claudeagent:start-work`.

**A turn ended with a safeguards refusal.** Claude Code continues a flagged turn once on its
own. When the turn still ends with `` Details: `[reasoning_extraction]` ``, OMCA sends one prompt,
marked as from the plugin, asking Claude to continue the task with conclusions, evidence and the
actions it took instead of its reasoning. It does so only for a turn you started in an
interactive session, never for its own prompt's turn, and not once you start typing. Other
refusals, such as a cybersecurity flag, are left to you: press Esc twice to rewind and rephrase,
or report a false positive with `/feedback`. `OMCA_DISABLED_HOOKS=refusal-recovery` turns the
follow-up off.

**A worktree agent cannot see your latest commits.** New worktrees branch from
`origin/<default branch>` by default, so unpushed commits are missing. Set
`"worktree": { "baseRef": "head" }` in your user settings to branch from your local HEAD.

**A write under `.claude/` still prompts.** In the default and `acceptEdits` modes Claude Code
prompts for every write there, auto mode sends it to the classifier, and an `Edit(.claude/**)`
allow rule changes neither. To stop the prompt repeating, choose the option in it that allows
edits to the `.claude` folder for this session.

**Setup changed nothing and asked nothing.** Under the `dontAsk` permission mode, every write
that would prompt is denied instead. Run setup in a mode that can prompt.

**A hook change does not take effect.** Close the `/plugin` menu or start a new session. In a
`--plugin-dir` session a saved mod file under `hooks/` reloads the mod by itself, while a change to
`hooks/hooks.json` or the server needs `/reload-plugins`.

**The status line is hard to read with a screen reader.** `OMCA_GLYPHS=ascii` replaces the
glyphs, bars and separators with plain text. The status line still writes color escapes.
