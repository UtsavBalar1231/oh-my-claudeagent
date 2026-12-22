# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

Claude Code stops loading `AGENTS.md` on its own once a project `CLAUDE.md` exists, so keep the
import above. `scripts/package.ts` excludes this file, so it never ships.

Directories with their own `AGENTS.md` (`hooks/`, `servers/`, `skills/`, `opencode/`, `scripts/`,
`statusline/`, `templates/`, `tests/`) document their internals there; read it before changing the
directory. `docs/references.md` lists the agents, skills, MCP tools, hooks, kill switches and state
files.

## Commands beyond AGENTS.md

- `bun test --timeout=180000 servers` (or `src`, `statusline`, `scripts`): one area's specs. The
  server specs need ast-grep.
- `bun scripts/package.ts --dry-run`: the file list that ships on the `plugin` branch.
- `just visual <view>`: tmux captures of a `tests/mod/visual/` view at 80, 120 and 200 columns.
- `just qa`: the manual pre-release harness against the mock model. CI does not run it.
- In a `claude --plugin-dir .` session, a saved mod file reloads the mod by itself;
  `hooks/hooks.json` and server changes need `/reload-plugins`.
- `OMCA_HOOK_TRACE=1` makes the server append each `omca_hook` call and its outcome to
  `.omca/state/hook-trace.jsonl`.
- To run a server hook handler without a session, send a `tools/call` request for `omca_hook` to
  `bun servers/omca.ts` from a scratch directory. The server roots `.omca/` at the git top level
  of its working directory.

## Architecture

OMCA is a Claude Code plugin (`.claude-plugin/plugin.json`) with an OpenCode V2 adapter beside
it. These runtimes share the pure library in `src/core/`:

| Runtime | Entry | Runs in | Typechecked by |
| --- | --- | --- | --- |
| Mod | `hooks/register.ts` | Claude Code's engine | `tsconfig.json`, against `.claude-plugin/types/` |
| MCP server `omca` | `servers/omca.ts` | bun over stdio, launched from `.mcp.json` | `tsconfig.runtime.json` |
| Status line | `statusline/main.ts` | bun, as a `statusLine` command | `tsconfig.runtime.json` |
| OpenCode adapter | `opencode/index.ts` (server plugin), `opencode/tui.tsx` (optional TUI) | the OpenCode server; the TUI runs in the terminal client and reads the server through `opencode/rpc.ts` | `opencode/tsconfig.json` |

### Where hooks live

- Settings hooks: each entry in `hooks/hooks.json` is `type: mcp_tool` and calls `omca_hook` on
  the `omca` server. `servers/tools/hook.ts` hands the payload to `dispatch` in
  `servers/hooks/registry.ts`, whose `REGISTRY` maps each event to handlers in `servers/hooks/`,
  run in order. A new handler needs a `REGISTRY` entry and its event in `hooks/hooks.json`.
- Mod events: `hooks/register.ts` binds the engine's `$` into a `Host` (`hooks/host.ts`) and hands
  each registration to `dispatch` or `dispatchStream` in `hooks/dispatch.ts`, which runs that
  registration's features in a fixed order, each in its own try/catch. The `state.set` check on
  the kept atoms (`agents`, `lanes`, `notices`, `pages`, `runs`) is the exception: its body is in
  `register.ts`. The mod's atoms are typed as `PluginState` in `types/index.d.ts`.
- `OMCA_DISABLED_HOOKS` takes the names in the kill-switch table of `docs/references.md`
  (`isHookDisabled` in `src/core/kill-switch.ts`). Neither dispatcher filters by it: a handler or
  feature is switchable only where its own code calls `isHookDisabled`, and some names are gates
  inside a handler (`task-continuation`, `drift-guard`, `final-verification`).

### How a run flows

- A run is a set of tasks on Claude Code's native task list, `<config dir>/tasks/<list id>/`, each
  with `metadata.run`. The last task has `metadata.final: true` and every other task as a blocker.
  No OMCA code writes these files: the `plan` skill's flow creates them through `TaskCreate`, and
  `start-work` executes them.
- At `session.start` the mod's `task-tools` feature sets `CLAUDE_CODE_ENABLE_TODO_TOOLS` and,
  when unset or handed down from a parent session, `CLAUDE_CODE_TASK_LIST_ID` to a list of the
  session's own, and writes the list id into the session's mod marker.
  Server handlers find the list through that marker (`readTasks` in `servers/hooks/status-file.ts`).
- `evidence_log` appends to `.omca/evidence/verification-evidence.json`. `readLedger` in
  `src/core/evidence.ts` is the ledger's only reader.
- The `task-completed` handler refuses to complete the final task until the ledger holds a passing
  `final_verification` naming that task's id. The `stop-gates` handler keeps a session that took a
  run on working while that run has open tasks, then runs the drift guard.
- Sessions can share a list, one set by hand or handed on, so a run is a session's only once it
  took it on. The server's guidance, subagent run context and Stop gate follow `takenRun` in
  `servers/hooks/status-file.ts`, which reads only the tasks of the runs in the session's
  `takenRuns`. `task-touch` adds a task's run there when the task is started or closed, and the
  session's status file keeps the names for a resumed session (`restoreRuns`). The mod's band and task
  rows follow the kept `runs` atom, which `task-list` fills from the conversation's own
  `TaskCreate` and `TaskUpdate` calls; `/clear` starts without it.
- The OpenCode adapter starts no server. It registers the same tools from `opencode/tools.ts` and
  keeps the run in `.omca/state/tasks/<id>.json` in Claude Code's file shape
  (`src/core/native-tasks.ts` reads both).

### Where model-facing text comes from

- `agents/*.md` and `skills/*/SKILL.md` load through Claude Code. `opencode/lib.ts` projects the
  same files into OpenCode definitions, so both hosts read one roster.
- `output-styles/omca-default.md` is an output style the user can pick in `/config`. OpenCode's primary
  agents always get it.
- `templates/claudemd.md` is injected by `servers/hooks/guidance.ts` on a session's first prompt
  and by `servers/hooks/session-start.ts` after compaction. Keep anything that varies per session
  out of it, so the prompt cache stays warm.
- `servers/hooks/subagent-context.ts` gives every subagent its start context.
- `servers/hooks/context-injector.ts` adds the matching `rules/*.md` (and a project's
  `.omca/rules/`) after a Read, Write or Edit, and the `AGENTS.md` files of a read
  file's directories, except one a `CLAUDE.md` on the path imports with `@`, which Claude Code
  has already loaded. Docs and project rules come only from the session's project, a repository
  inside it, or a worktree git lists for it; a file elsewhere gets the session's own rules.

## Contracts that span files

- An MCP tool's name or input schema appears in its `servers/tools/` module, in the golden
  `tests/fixtures/mcp/expected-tools.json` that `servers/omca.spec.ts` checks, and in every
  `mcp__plugin_oh-my-claudeagent_omca__<tool>` reference in agents, skills and templates. Only
  `evidence_log` and `notepad_write` load without tool search.
- Keyword triggers live in `src/core/keywords.ts`, read by the server's `keyword-detector` and
  `slash-mode-detector` and by the mod's `keyword-paint`.
- `src/core/status-line.ts` renders for both `statusline/main.ts` and the mod's
  `hooks/status-line.ts`.
- `refusalOf` in `src/core/refusals.ts` parses OMCA's own refusal reasons back for the mod's
  transcript rows. A reworded refusal must still parse.
