# Oh-My-Codex-Agent

OMCA uses separate host packages. The Codex package bundles the runner, hooks,
read-only MCP server and five explicit skills plus an automatic router. It shares shell checks, Git tree
stamps, locks and bounded file reads with the other adapters. It requires Bun and
Git on the machine executing the commands. The CLI qualification target is Codex
0.178.0. Desktop and remote execution need separate qualification.

## Install the published plugin

Use one marketplace per installation. If you already use `omca-local`, disable
that copy before enabling the published plugin.

```sh
codex plugin marketplace add UtsavBalar1231/oh-my-claudeagent
codex plugin add oh-my-codex-agent@omca
codex plugin list -m omca
codex mcp list
```

Check that the plugin and `omca_codex` are enabled. Start a new session.
After an update, use `/hooks` to review changed OMCA commands. Without hook
trust, skills and MCP remain available but automatic tracking, shell checks
and continuation are inactive.

Use the skill picker to select setup, plan, start-work, review or handoff from
oh-my-codex-agent. The installer leaves user agent definitions alone. The two
role templates are optional. In the CLI, open `/statusline`, choose a provider,
then select **OMCA progress**. Switch back to **Default status line** to disable
it. Without a custom footer, ask for the OMCA status tool with the checkout root.

The task sidebar and selected footer fields require OMCA v4.10.2 or later.
Both were tested on Codex CLI 0.179.0.

## Try it in isolation

From the development checkout run `bun install --frozen-lockfile` and
`just smoke-codex`. The smoke test uses a disposable home and a loopback
Responses server. It installs the package, requests the status tool and checks
the returned text. No account or real model is needed.

For interactive testing use a new marketplace directory and a separate home.
The existing compatibility install may use the same marketplace name.

```sh
just build-codex tmp/omca-native
export CODEX_HOME="$(mktemp -d)"
codex plugin marketplace add "$PWD/tmp/omca-native"
codex plugin add oh-my-codex-agent@omca
codex plugin list
codex mcp list
codex
```

## Terminal display

Select **OMCA progress** in `/statusline`. The footer reads the items in
`tui.status_line` in their configured order. An active OMCA checklist or run
adds a progress row above those fields. The row includes the active step,
blockers, observed agents and check results when available. Task progress
comes from the OMCA hooks. Codex does not send its built-in task list to
status line providers.

For example, set these items under the existing `[tui]` section in
`config.toml` and start a new session.

```toml
status_line = [
  "model-with-reasoning", "current-dir", "git-branch", "permissions",
  "pull-request-number", "context-remaining", "five-hour-limit",
  "weekly-limit", "task-progress",
]
```

`context-remaining` and the usage limits show the percentage left.
`context-used` shows the percentage consumed. Reset times use local time.
The footer omits unavailable values. Older clients that omit the item list
get the default OMCA layout with usage percentages labeled as used.

`git-branch` includes modified (`~`), staged (`+`) and untracked (`?`) file
counts. Local status refreshes at most once every five seconds.
`branch-changes` counts committed additions and deletions since the merge
base with the local tracking ref for the default branch. It falls back to
`main` or `master`. Selecting `pull-request-number` lets the provider run
`gh pr view` in the background to find the branch's open pull request.
The result is cached for 90 seconds on the same checkout and commit.
Remove that item to disable GitHub lookups.

Short windows can clip rows. Set `OMCA_COMPACT=1` to hide meters and
reset times and let the fields wrap together. Set `OMCA_GLYPHS=unicode`
or `ascii` if the terminal font lacks Nerd Font icons. The plugin leaves
the native composer, transcript, agent panes and keyboard shortcuts intact.

## Task sidebar

On a multi-step checklist, OMCA asks the coordinator to show `Tasks.md`
once per checkout and thread when Codex offers `open_in_codex`. Codex
0.179.0 opens a **Snapshot**. Press `Ctrl+Space`, release, press `s` to
focus the sidebar, then press `Enter` to open the live file. If the pane
already has focus, press `Enter` directly.

With the default shortcuts, use `Ctrl+Space` then `t` to select a tab,
`z` to zoom the focused pane or `c` to return to the composer. Press
`Ctrl+Space` then `s` while the sidebar has focus to hide it. Updates
leave it hidden. Ask to reopen the task sidebar to see it again.

The footer and sidebar use the same tasks. An active managed run takes
precedence over its checklist mirror. After work stops, the document keeps
the last recorded state. Edit tasks in chat. OMCA replaces the Markdown
file atomically under `$CODEX_HOME/omca/progress/` and ignores manual edits.
Set `OMCA_DISABLED_HOOKS=sidebar` to disable the preview while retaining
checklist tracking and the footer. Clients without a sidebar keep the
usual checklist and chat updates.

## Work in the main conversation

Launch stock `codex`. On CLI 0.178.0, enable the native checklist in
`config.toml` if the model does not have the tool.

```toml
[tools.update_plan]
enabled = true
```

OMCA asks the coordinator to interview you before open design decisions,
use a native checklist for multi-step work and keep routine updates quiet.
Codex controls how the checklist is displayed and collapsed. Plan mode uses
a written plan. Clients without a footer use short chat summaries.

During work, the footer prioritizes the active step, progress, observed
agent roles, blockers and check results. Ask “show tasks”, “what failed?”,
“block task 3” or “move task 4 before task 2” in chat. Keep prerequisites
first and stable task numbers when moving steps. A blocked step appears
as pending with a [blocked] label. Automatic tracking never arms continuation.
Explicit managed runs remain authoritative and use the runner's own guards.

Trusted hooks mirror successful native checklist calls under
`$CODEX_HOME/omca/progress/`, keyed by checkout and thread. The plugin
retains a bounded snapshot with short titles, task status, dependencies,
agent roles, event IDs and observed failures. Keep secrets out of task titles.
No raw prompt, command, output, or agent message is copied. Stop and interrupt
hide live progress. A resumed thread can query the saved checklist without
restarting execution. Set `OMCA_DISABLED_HOOKS=tracking` to stop collection.
Remove the progress directory while Codex is closed to clear saved snapshots.
The old standalone panel and its watch file are no longer used.

## Local compatibility build

For mixed Codex versions, use a dedicated local marketplace. The 0.173.0-alpha.4
app server sees portable skills but skips portable hooks. The local build uses
a Codex manifest and relative MCP launch path for compatibility. It keeps the
same runner, hooks and skills. Use a new output directory and keep it available
while the marketplace is registered.

```sh
bun scripts/qa/codex-smoke.ts --local
bun scripts/build-codex.ts "$HOME/.local/share/omca-codex/marketplace" --local
codex plugin marketplace add "$HOME/.local/share/omca-codex/marketplace"
codex plugin add oh-my-codex-agent@omca-local
codex --no-daemon
```

If you have an older Codex compatibility plugin, disable its Codex entry before
using the replacement. Review only the OMCA commands in `/hooks`. If the plugin
list differs between sessions, compare `codex --version` with
`codex app-server daemon version`. Test with `codex --no-daemon` before
using `/daemon` to update an older service. Updating can interrupt work.

## Prompt routing

Ask naturally. “Plan this migration” selects planning, “review this plan”
selects review, and “implement the plan” selects execution. “Keep going”
routes to an existing running or paused session. Ordinary fixes get a reminder
to check the change without creating a managed run. The prompt hook only
supplies guidance for these requests. The coordinator performs the requested
work under native permissions. A pause or interrupt can disarm continuation.

The opt-in hook works alongside the model-selectable route skill. Without
hook trust, automatic selection depends on the model. The explicit skills
remain available in the picker. Set `OMCA_DISABLED_HOOKS=intent` to suppress
prompt hints from the hook. This leaves the native skill picker and pause
handling intact.

## Chat presentation

The startup hook asks for short result-first updates, grouped tool findings,
and evidence with file locations. For a managed run, the MCP tool reports up to five
task numbers per active or blocked group and the next ready task. Automatic
checklists include titles. Evidence notes stay in the run ledger.
The client controls message layout and tool cards. Set
`OMCA_DISABLED_HOOKS=chat` to omit startup formatting guidance.

## Run lifecycle

Planning is read-only. Start-work takes tasks in dependency order. A coordinator
can start, link, begin, finish or block tasks, pause, resume, and close a run.
The runner executes checks using fixed argument lists. The available checks are
`just test`, `just ci`, `just typecheck`, `just lint` and `bun test`. Check what
the project defines before running them. Use native shell permissions throughout.
A missing executable, an interrupted check, a changed tree or a later failure
leaves the run without a current pass. Complete or block each task, review the
full diff and run a final check. When git is too slow to compare the tree, the
run can still finish, and the output says the code could not be checked.
Earlier checks remain in the history. A run
saved without a final check needs a fresh pass before finishing.
Blocked tasks produce a partial outcome. Abandoning work preserves the gaps.

Run state lives in `.omca/state/codex/<session>.json`. Keep it out of commits.
Task titles, notes, reviews, check names, timestamps, Git tree hashes and exit
codes stay there. Output streams go to the shell. The status tool and footer
show progress and task titles, never evidence notes. The footer can also display the
client-supplied model and context usage. Treat all saved work as untrusted data.
The store is limited to 4 MiB per session and 100 tasks per run. A fork starts
with independent state. History, comparison and handoff operate within one
session. A handoff to another session requires fresh checks.

Stop may continue an explicitly running session up to ten times. Three successive
stalls, a pause request or an interrupt pause it. Use resume to continue or abandon to close paused work
with outstanding tasks recorded as blocked. Only one verification check can
run at a time. If its process dies before recording an exit, abandon the
interrupted run and start a new one. A pause invalidates an in-flight check
for completion even if its exit is later recorded.
Set `OMCA_DISABLED_HOOKS=codex` to disable the adapter's hooks for diagnosis.
Status reads never start a run. The ledger supports coordination and review,
and anyone with write access to the checkout can change it.

## Migration and rollback

Keep the legacy install until native discovery, startup, permissions, task
checks, interruption, resumption and the selected UI have passed in each client
you use. Avoid enabling both hook sets in one home. Leave Claude Code and
OpenCode installations independent. Back up the home configuration before
switching marketplaces. To roll back, disable the native plugin in the client,
restore the prior marketplace and enable its previous plugin version. Preserve
the checkout state for handoff. Remove only optional role files you installed.

Release builds use the tagged checkout. The Codex package branch contains the
plugin at its root. The main branch marketplace pins the package commit. The development
checkout includes the release procedure in CONTRIBUTING.md.
