# OpenCode V2 adapter

`index.ts` is the server plugin. `tui.tsx` is the optional terminal companion;
`tui-panel.tsx` renders its session panel with native theme and interaction APIs.
`rpc.ts` is its import-safe contract. `state.ts` reads checkout-local OMCA state and
`tasks.ts` writes the task list. `tools.ts` registers native, session-aware tools. `spacing.ts`
finds words run together in a delegation prompt with `words.txt`, a SCOWL word list whose header
carries its copyright notice; `guard.ts` refuses the `subagent` call on it. `lib.ts` projects shared
Markdown bodies and metadata into native definitions; it owns no second prompt
roster. `workflows.ts` contains OpenCode-specific coordination. `continuation.ts` keeps the
coordinator working a run when its session would go idle.

`evidence_log`, `notepad_write` and the task tools stay out of Code Mode. A tool whose shared
annotation says `idempotentHint: true` registers with `codemode: { idempotent: true }`, so Code
Mode may stop it at a suspend and run it again on resume.

Package installs load `tui.generated.js`, compiled from the same TypeScript UI.
Run `just build-opencode` after UI or RPC changes. Do not edit the artifact by
hand or bundle host packages into it; CI checks its source freshness.

`setup` throws before registering anything when OpenCode is older than 2.4.5, the floor in
`index.ts`; a major-0 development build or a version that does not parse is not checked. CI
installs a newer OpenCode, so a sync or release that keeps the floor runs `just test-opencode`
with the floor's `opencode` on `PATH` as well.

Use the public OpenCode V2 APIs and the installed SDK types. Do not import private
OpenCode services, local credential files, or its SQLite database.

Resolve the current session location for each operation. Keep execution cwd,
checkout-local state, and the plugin installation directory separate. Never
change process cwd or environment to supply per-session context.

The TUI reads server snapshots over RPC. It never reads server paths on the client
machine. Viewing a panel must not change the task list, run a model, or create state files.
Use additive native slots and semantic theme tokens; preserve native navigation.
While a run is open, the Tasks tab also lists the session's running background jobs from the
experimental `ctx.data.job`, re-read on `experimental.job.updated` and on the panel's timer, and
says the continuation waits on them while the continuation is on and a job holds the run. A host
without `ctx.data.job` draws no Jobs section.

A run lives in `.omca/state/tasks/<id>.json`, in the file shape Claude Code uses for
its own list, so `src/core/native-tasks.ts` reads both. OpenCode's `todowrite` cannot
carry a run: it is off unless the user sets `experimental.todo`, and a plugin cannot
set it. It replaces the whole list on every call, its items have only `content` and
`status`, and the list exists only in that session's message history. Only the `omca`
agent writes tasks, which the tool refuses from any other agent and the context hook
hides from them. `omca_task_update` holds a run's final task until its verdict is logged.

Native permission checks apply to custom tool filesystem operations too. Plan
mode cannot apply mutations, the task list included. Child agents have their own
permissions, so read-only delegation must be explicit. Permission rules from the user's
config and the session come after an agent's own and win, so the specialists' contract is
also held in `execute.before`, which sees every call, Code Mode's inner calls included:
read-only agents never edit, run a shell, generate images or video, or use the `opencode_*`
tools in `HOST_MUTATORS`; specialists never schedule automations or delegate, through
`subagent` or the `SESSION_DELEGATION` tools that create or prompt another session; `omca` never
delegates to `general` or `explore`. Each agent's native deny rules list the same tools, so a
denied tool is also hidden from it. `omca_ast_replace` with `dry_run: false` and
`omca_notepad_compact` refuse read-only agents in `tools.ts`. Specialists cannot call
`question`, as OpenCode's own subagents cannot; they report blocking questions to the
coordinator.

An agent's declared effort is applied per request in `experimental.model.resolve`, and only
when its tier model lists that variant: an unknown variant fails the request, and the host
resolves an unchosen variant as `"default"`.

OpenCode has no Stop veto. Its `experimental.idle` session hook runs before a session goes
idle, and a `session.synthetic` message admitted there runs in the same execution. A session
takes a run on when it creates a task of it, or starts, completes or closes one as blocked, and
its record keeps the run's name. While a run it took has open tasks, `continuation.ts` admits a
continuation for the session if it is a top-level `omca` session with none of its own subagent,
image, video or script work, or test, build or lint command, running in the background (`holds`,
in `rpc.ts` so the panel and `continuation.ts` share it). Other background shells do not hold
it, since a dev server never ends. It holds on a pause request in the last user message, and
stops after 3 continuations in a row get no tool call or 10 pass with no task changing, until
the next user message. The `prompt` hook records each user message too, because compaction can
fold it out of the context the idle hook reads. Each session's record is kept in `ctx.storage` under
`continuation/<sessionID>` and loaded on first use, so a plugin reload or restart, or the
host evicting an idle location, keeps it. A hook that rejects fails the session, so each hook
catches every error.
`OMCA_DISABLED_HOOKS=task-continuation` (or `stop-gates`) turns it off.

`checks.ts` logs each finished plain test, build or lint `shell` command (`plainCheckType` in
`src/core/verification.ts`), seen in `execute.after`, in the checkout's evidence ledger, as Claude
Code's `verification-recorder` does: `origin: "observed"`, the agent as `verified_by`, and the
tail of the output with secrets masked. A plain check that OpenCode moves to the background at its
timeout is logged when OpenCode's inbox notice of its end arrives (`session.inbox.enqueued`, read
by `shellEnd` and paired with the call by shell id in `backgroundRuns`); a run that ends cancelled,
failed or without an exit code, or whose notice never comes (OpenCode sends none when a `wait` call
claimed the result or the session closed), logs nothing, nor does a command that is not plain or a
run by the plan agent. A logged end refreshes the panel as a foreground call does. It writes only
OMCA-owned paths, the append rotates the ledger when it is over its cap, and it asks for no
permission, since the shell call itself was approved.
`OMCA_DISABLED_HOOKS=verification-recorder` turns it off. A checkout's sessions
share its list, so a run is a session's only while `continuation.ts` holds its name in the armed
record: from the session's own task create, start, completion or blocked close until its runs
finish. The record stores `runs`, and one stored without them reads as disarmed. `decide` reads
only those runs' tasks (`ownTasks`), so another session's run is never continued. `takenRuns`
returns the names, whatever the kill switch says. The `context` hook gives each `omca-*` worker
whose coordinator took a run on that run's name once per session, with the notepad call for
workers that can write and a report-it line for the read-only ones. The snapshot's `isRunTaken`
is true, and its `run` is the session's own, while a run the session took has open tasks;
otherwise the snapshot shows the checkout's run to any session and the footer stays hidden.

The `omca` coordinator's rules reach it through the agent's `instructions`, not `system`, so it
keeps OpenCode's own model-specific prompt. Every primary agent, `omca` included, gets the output
style from the `context` hook only.

Historical evidence, completed tasks, and current-checkout verification are different states.

Run `just test-opencode` for adapter tests and `just ci` before claiming the change
verified. Integration tests require the supported OpenCode executable on PATH.

`state.ts` re-exports the checkout containment and bounded-read helpers from
`servers/local-state.ts`. `guard.ts` re-exports the shell checks from
`servers/shell-guard.ts`. Test both adapters after editing those modules.
