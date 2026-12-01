# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

The import above carries the commands, runtime boundaries, prompt rules and packaging rules.
Claude Code stops loading `AGENTS.md` on its own once a project `CLAUDE.md` exists, so keep the
import. `scripts/package.ts` excludes this file, so it never ships.

Directories with their own `AGENTS.md` (`hooks/`, `servers/`, `skills/`, `opencode/`, `scripts/`,
`statusline/`, `templates/`, `tests/`) document their internals there. Read that file before
changing the directory, and update it in the same change when the directory's structure changes.
`docs/references.md` lists every agent, skill, MCP tool, hook, kill switch and state file.

## Commands beyond AGENTS.md

- `bun test --timeout=30000 servers` (or `src`, `statusline`, `scripts`): one area's specs. The
  server specs need ast-grep.
- `bun scripts/package.ts --dry-run`: the file list that ships on the `plugin` branch.
- `jq -r '.hooks | keys[]' hooks/hooks.json`: the registered settings-hook events.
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
| OpenCode adapter | `opencode/index.ts`, `opencode/tui.tsx` | the OpenCode server | `opencode/tsconfig.json` |

### Two homes for hooks

- **Settings hooks.** Each entry in `hooks/hooks.json` is `type: mcp_tool` and calls `omca_hook`
  on the `omca` server. `servers/tools/hook.ts` hands the payload to `dispatch` in
  `servers/hooks/registry.ts`, whose `REGISTRY` maps each event to handlers in `servers/hooks/`,
  run in order. A new handler needs a `REGISTRY` entry and its event in `hooks/hooks.json`.
- **Mod events.** `hooks/register.ts` binds the engine's `$` into a `Host` (`hooks/host.ts`) and
  gives each event one dispatcher from `hooks/dispatch.ts`, which runs that event's features in a
  fixed order, each in its own try/catch. The mod's atoms are typed as `PluginState` in
  `types/index.d.ts`. The destructive-command guard is a mod feature on `tool.check`
  (`hooks/bash-guard.ts`, with patterns in `src/core/destructive.ts`), not a settings hook.
- `OMCA_DISABLED_HOOKS` takes handler and feature names (`isHookDisabled` in
  `src/core/kill-switch.ts`). Neither dispatcher filters by it: each handler and feature checks
  its own name, so a new one calls `isHookDisabled` to be switchable.

### How a run flows

- A run is a set of tasks on Claude Code's native task list, `<config dir>/tasks/<list id>/`, each
  with `metadata.run`. The last task has `metadata.final: true` and every other task as a blocker.
  No OMCA code writes these files: the `plan` skill's flow creates them through `TaskCreate`, and
  `start-work` executes them.
- At `session.start` the mod's `task-tools` feature sets `CLAUDE_CODE_ENABLE_TODO_TOOLS` and
  `CLAUDE_CODE_TASK_LIST_ID` when unset, and writes the list id into the session's mod marker.
  Server handlers find the list through that marker (`readTasks` in `servers/hooks/status-file.ts`).
- `evidence_log` appends to `.omca/evidence/verification-evidence.json`. `readLedger` in
  `src/core/evidence.ts` is the ledger's only reader.
- The `task-completed` handler refuses to complete the final task until the ledger holds a passing
  `final_verification` naming that task's id. The `stop-gates` handler keeps a session that touched
  the run working while it has open tasks, then runs the drift guard.
- The OpenCode adapter starts no server. It registers the same tools from `opencode/tools.ts`,
  keeps the run in `.omca/state/tasks/<id>.json` in Claude Code's file shape
  (`src/core/native-tasks.ts` reads both), and continues a run on session idle in
  `opencode/continuation.ts`.

### Where model-facing text comes from

- `agents/*.md` and `skills/*/SKILL.md` load through Claude Code. `opencode/lib.ts` projects the
  same files into OpenCode definitions, so both adapters read one roster.
- `output-styles/omca-default.md` is the always-on output style.
- `templates/claudemd.md` is injected by `servers/hooks/guidance.ts` on a session's first prompt
  and by `servers/hooks/session-start.ts` after compaction. Keep anything that varies per session
  out of it, so the prompt cache stays warm.
- `servers/hooks/subagent-context.ts` gives every subagent its start context.
- `servers/hooks/context-injector.ts` adds the matching `rules/*.md` (and a project's
  `.omca/rules/`) after a Read, Write or Edit, and the `AGENTS.md` and `README.md` of a read
  file's directories.

## Contracts that span files

- An MCP tool's name or input schema appears in its `servers/tools/` module, in the golden
  `tests/fixtures/mcp/expected-tools.json` that `servers/omca.spec.ts` checks, and in every
  `mcp__plugin_oh-my-claudeagent_omca__<tool>` reference in agents, skills and templates. Only
  `evidence_log` and `notepad_write` load without tool search.
- Keyword triggers live in `src/core/keywords.ts`, read by the server's `keyword-detector` and by
  the mod's `keyword-paint`.
- `src/core/status-line.ts` renders for both `statusline/main.ts` and the mod's
  `hooks/status-line.ts`.
- `refusalOf` in `src/core/refusals.ts` parses OMCA's own refusal reasons back for the mod's
  transcript rows. A reworded refusal must still parse.

## Writing rules (from CONTRIBUTING.md)

No hook, linter or test enforces most of these; review does.

- Prose has no em or en dashes and enumerates rather than counts. Model-facing files (`agents/`,
  `skills/`, `templates/`, `output-styles/`, every `AGENTS.md`) state current behavior only, never
  history or version changes.
- Agent and skill prompts state the behavioral rule and leave out the mechanism: no hook handler
  names, no hook event names as mechanisms, no `.omca/state/*.json` paths and no
  `OMCA_DISABLED_HOOKS`. `omca-setup` is the one exception.
- A prose pass leaves byte-identical: frontmatter, headings that specs grep (such as
  `### Completion Signaling` in `agents/planner.md`), code blocks, tool names, file paths and
  bracketed tokens such as `[VERIFICATION]`. Grep before renaming a heading.
- TypeScript gets no comment by default. A comment holds a non-obvious why, an invariant or a
  constant's derivation, and never names a plan, task or phase.
- A skill's `description` plus `when_to_use` stays within 1,536 characters
  (`just validate --check claims`), and an MCP tool description under 2,048.
- No tracked file is a bash, sh or python script (`just validate --check tree`).
