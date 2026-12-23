# Hook inventory

`hooks/hooks.json` is the canonical hook registry. Query it directly for counts.

## Hook events

Registered here: `SessionStart`, `UserPromptSubmit`, `UserPromptExpansion`,
`SubagentStart`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `Stop`,
`TaskCompleted`.

Regenerate that list with `jq -r '.hooks | keys[]' hooks/hooks.json`. Every other platform
event is unregistered on purpose; `docs/references.md` carries the per-event reason.

## The mod

`register.ts` is the only file that calls `on()`. It hands each registration to a dispatcher from
`dispatch.ts`, which runs that registration's features in a fixed order, each in its own
try/catch; the `state.set` check on the kept atoms is the one registration with its own body. `host.ts` defines the `Host` closures a feature receives in place of `$`, so a
feature module takes `host` and never `$`. The features are `bash-guard`, `server-check`,
`mod-marker`, `agents-tracker`, `agent-rows`, `agent-live`, `metrics`, `band`, `pane` with its `tabs/`, `footer`,
`group-rows`, `blocker-rows`, `brief-rows`, `notify`, `report-receipts`, `keyword-paint`, `completion`, `refusal-recovery`, `omca-router`, `task-tools`,
`task-list`, `task-rows` and `status-line`. `doctor.ts` runs the Doctor page's checks and fixes for `tabs/doctor.ts`; it registers
no event. `project-root.ts` gives `host.session.root()` the repository top level of the engine's
root, as the `omca` server names its root, so a launch from a subdirectory reads and writes the same
`.omca/`. Pure logic lives in `src/core/`.

The mod's only view of planned work is Claude Code's native task list. State is the task files under
`<config dir>/tasks/<list id>/`; the mod has no plan file format, parser or registry, and it keeps
OMCA's task view in one tab. Sessions can share a list, so the band and `task-rows` follow
only the runs in the `runs` atom: the runs whose tasks the conversation's own task calls wrote, which
`task-list` records after each call. The atom lasts with the transcript, so `--resume` brings it back and
`/clear` starts without it. The band shows a run line and its Task list button while such a run has open
tasks, with a status file error and nothing else: it carries no verification row. That line also counts the tasks in progress
that belong to no run. `task-rows`
writes one transcript row per main turn that changed such a run, since Claude Code draws nothing for the task
tools' calls. The spinner carries no task facts.
As a main-conversation `TaskUpdate` completes a run's final task, `task-rows` also hands the model the
receipt's figures as `context` (`[RUN COMPLETE]`), so they reach clients that draw no card.

`mod-marker` and `metrics` write through `writeAtomic` in `host.ts`: a `.tmp` file beside the target,
moved over it with `fs.rename`. Where the move is refused (a background session whose folder is not
yet trusted, or a Windows file the server holds open) the temp file is removed, best effort, and the
text is written in place; a temp file that stays is swept by the server's start-up. The doctor's fix
stats the settings file for its `version` before reading, backs it up with `fs.copy`, and writes with
`fs.write` `ifVersion`; a write that is not set reports the file as changed since the check and keeps
the backup. A path that is a link, or a stat with no `version`, takes a plain `fs.write`, since a
conditional write follows no link and needs a version to hold.

`task-tools` turns the task tools on and names the session's own list at `session.start`, each only
where nothing has set its variable, and sets `OMCA_TASK_LIST_OWNER` to `<session id>:<list id>`
beside a list it names. The variables outlive a reload of the mod, so a reload still knows its own
list, and a process started from a session inherits them under a session id of its own, so it names
its own list in place of the handed-down one. The marker reports the list in use as `task_list` and
the list the mod named for the session as `own_task_list`, null while the session only used a list
someone set; a resumed session takes back its own list, else the one it used, from the marker under
its root or, when none is there, under another worktree of the repository. A marker without
`own_task_list` is an older OMCA's, and the checkout-wide list such an OMCA named
(`omca-<checkout name>-<8 hex characters>`) is never followed, since every session shared it. At
`session.load`, a `/resume` of a saved session moves a list the mod named to that session's, while
`/clear`, a branch and a rewind move only the owner variable. `mod-marker` writes the swapped-in
session's marker there, and every session's marker at `prompt.submit`, ahead of the server's prompt
hook, which counts no marker older than the server.

`task-list` reads the list into the `tasks` atom at `session.start` and `session.load`, after each
`TaskCreate` and `TaskUpdate` and at each main `turn.complete`, and the open pane's tick reads it every
2 s. It keeps finished tasks whose files Claude Code deleted, until the session moves to another list.
It also registers `/tasklist`, which opens the `omca` pane on its Tasks tab.

`pane` owns the one `omca` pane: the tab bar with its badges, the seat, the tick and the routing of
focus and scroll events to the open tab. `seatOf` asks for `placement: "full"` for the `full` argument
and, in the fullscreen layout, on a terminal under 110 columns, where the engine seats no dock and
draws fewer inline rows than it reports. A pane's body takes the rows it is given in every placement
but `inline`. Stats and Doctor read as their tab is shown; the rest is read on the tick.

`rows.ts` holds the one visual language of the tabs: `Section` (a heading with its rule), `pressRow`
and `pressBlock` (a row or several that press as one), `Keys` (the key row, its status at the right
edge) and `Page` (a head, a body that scrolls in a region, the keys on the last row). On the terminal a
pressable row is a card, a Button that holds a `Box` (Claude Code 2.1.337): the engine draws its focus
as a bar in the card's left column and inverts nothing. Each terminal drawing keeps one column free at
its left (`GUTTER`) for that bar, and the row sits in it by a negative margin. A card may hold only
Box, Image, Svg and text, so nothing in one is `Code`. Desktop draws a Button's `Text` children `mono`,
padded to `BUTTON_CHROME_CELLS` short of the pane, since its Button pads each side and cuts what runs
past with an ellipsis. VS Code and mobile draw only a Button's label, so there the label is the Button
between the row's text (`hasRowButtons` in `ui.ts`).

The Tasks tab groups tasks as Now, Ready, Blocked, Later and Done, and its bar (`planBar` in
`src/core/plan-bar.ts`) puts a task one stage after the latest task it waits for. A running task draws
the trace of the open agent whose description or brief quotes the task's subject. The Agents tab's
traces come from `callsOf` in `agents-tracker`, a map in this process: the calls that ended with their
start and duration, then the ones under way. `trace` in `src/core/trace.ts` gives each cell the
strongest act that touches it. A drawing reads that map and never a transcript. `view.isSpoken`, from
`session.info().isScreenReader` read at each drawing, puts words in place of every bar.

`agent-live` answers `ui.render` for `AgentRow`, the rows Claude Code lists running agents in under the
prompt. The tree stands for all that follows the engine's bullet. It passes on a remote surface and for
an agent the tracker never saw start.

These features redraw Claude Code's own transcript rows on the terminal, and every other surface
keeps the engine's rows. None of them reads a file during a drawing, and the row hooks read only
atoms written once per turn or per finished agent, since a row subscribes to every atom it reads.

- `footer` keeps each main turn's tokens, cost, verification receipt and the agents still running
  in the `turns` atom at `turn.complete`, and draws them in the `TurnDuration` line. A line belongs
  to the main turn that started last before the line was first drawn (`turn.start` times, kept in
  the module), so a turn that ends before the previous turn's facts land still draws its own; a
  line first drawn before any start, as after /resume, and a line whose turn has no record yet keep
  the engine's.
  The line names the agents the engine lists in `waitingFor`. The engine keeps its own line, with
  the facts on a row beneath, in the ctrl+o view (`isExpanded`), while the turn waits on a
  workflow, and while agents run that the props do not name. A session without a terminal gets the facts as the `turn.complete` text instead.
- `agent-rows` redraws the `ToolUse` row of a single Agent call from its own input (registered
  with `props: { tool: "Agent" }`, so no other tool row reaches the mod); several agents
  launched together are one engine block no hook reaches. It also keeps a finished subagent's
  type, task (cut at 200 cells), status, duration, call count, tokens and the first line of its
  reply in the `notices` atom at the agent's `turn.complete`, after `agents-tracker` has closed its
  row, for the newest 50 agents, and redraws the `UserMessage` row of origin `task-notification`
  whose `task.id` it holds. The atom lasts with the transcript, so the rows redraw after `--resume`.
  `isExpanded` (ctrl+o) keeps the engine's rows.
- `group-rows` appends rows under a folded `ToolGroup`, read from its calls' own output: one per
  verification call (`isVerificationCommand`), and for a Read that returned a picture a name row, with
  an `Image` under it for a PNG (the first three per group; the rest keep the name row). A name row
  with a path is a plain Button whose press opens the file in the default viewer (`xdg-open`
  detached through `sh -c`, `open`, or `explorer.exe`); a file that is gone, or a viewer that
  fails to start, shows a toast. A picture
  whose bytes do not open as a PNG keeps its name row, since one bad `Image` refuses the whole
  tree. The previews share one tree's 2 MiB of picture bytes, the first first, and one that no
  longer fits is passed as its file. After the first picture of each kind it draws, bytes or a file,
  the feature blits it: a refusal that names the alt means the terminal shows that kind only as
  text, and every later preview of that kind is the name row alone; any other refusal leaves the
  next preview to ask again. tmux and iTerm2 3.5 and later
  draw bytes and not a file, and a refusal carrying `fix: "tmux-passthrough"` writes one transcript
  line naming tmux's `allow-passthrough` and `focus-events`. The picture's box follows the cell
  size the terminal reports (`engine.cellPixels`), or a cell twice as tall as it is wide where it
  reports none or the client refuses the read.
  A TaskUpdate call whose completion OMCA held gets OMCA's refusal row appended, and a group whose
  every call is a guard refusal draws each call's header and refusal rows in its place. Those two follow
  `blocker-rows` in `OMCA_DISABLED_HOOKS`. An expanded group is left as drawn.
- `blocker-rows` replaces the `ToolResult` row of a standalone refused call, in the normal view only
  (`isExpanded` false), with OMCA's two-line row. `refusalOf` in `src/core/refusals.ts` reads the
  refusal back from the reason text OMCA wrote, only where the engine puts a refusal: at the start of
  the text, after one of its wrappers, or, for the comment check's two heads, after a bare `Error: `
  that Claude Code gives a refused Write or Edit. A failed command that only quotes a reason
  matches nothing. The task subject comes from the `tasks` atom's last sync, not a read in the
  drawing. A missing prop, an expanded view, a remote surface or `OMCA_DISABLED_HOOKS=blocker-rows`
  leaves the engine's row. The Stop-hook holds and the comment gate's advice draw no row: no render
  component carries them.
- `brief-rows` redraws the `UserMessage` row of origin `coordinator` in the agent view: the brief main
  sends a subagent and every later message main sends it. The row is a `❯` gutter (`>` on the ASCII
  tier), a dim header and the brief's fields. `briefFields` in `src/core/brief.ts` reads OMCA's
  `[LABEL]:` and `1. LABEL:` lines at column 0 outside a code fence; a label draws bold in `claude`
  and each body goes through Claude Code's own `Markdown`, in full, so ctrl+o draws the same tree.
  Text with no label is one unlabeled field. The header names the agent, its short model, its effort
  once a `turn.step` reports it, and the size, or reads `follow-up` for a message main sent with
  SendMessage, or the size alone. The records behind the header are module values keyed by the row's
  exact text: `agent.spawn` notes each prompt, `turn.step` the effort, and a main-loop SendMessage
  `tool.call` (its own registration, beside the subagent one) the message, each capped at 200 newest.
  They are gone after a reload or `--resume`, and the header falls back to the size. The composer's
  and a notification's rows, a remote surface, a text over 100,000 characters and
  `OMCA_DISABLED_HOOKS=brief-rows` leave the engine's row.

`status-line` draws OMCA's status line at the engine's `StatusLine` site, from the renderer that
`statusline/main.ts` runs (`src/core/status-line.ts`), so a user who never ran the setup step still
has it. The hook passes, leaving the engine's line, unless the site holds no output (`text` is null),
is not managed, has a row to spare (`maxRows` above 0), the merged settings name no `statusLine`, the
`statuslineMode` option is not `off` and `OMCA_DISABLED_HOOKS` does not name `status-line`. It builds
the payload from engine calls (`$.session.model`, its id spelled as the settings payload names it,
`usage`, `cwd`, `info`, the `agent` setting when `info` names no agent type, the latest main-loop
`turn.step` effort, the prompt cache from `usage`) in place of the stdin payload, so vim mode, pull request, lines
changed, worktree and added directories stay absent, and passes `maxRows` as the line cap and
`COLUMNS` and `OMCA_GLYPHS` as the environment. Git comes from `git status --porcelain=v2 --branch -u`
and `git remote get-url origin` through `host.process.run`, kept for 5 seconds as the settings
command's cache is, and any failure draws without the git segments. The engine reports no miss
time: a main-loop `turn.step` whose usage read no cache tokens and wrote some, while `usage`
holds `lastMissCauses`, records the time as a module value, never for a session's first step, and
`session.start` clears it. A main-loop `turn.complete`
invalidates `ui.render`, and so does a main-loop `turn.step` at most once in 5 seconds, since the
redraw runs every OMCA site on screen again.

`notify` sends one `$.ui.notify`, titled `OMCA`, when the last background agent of a wave ends. The
wave is a module value, not an atom, so a change redraws nothing: `agent.spawn` adds an agent that
has an `agentId`, is not denied and is not a teammate, and a spawn with `resume` puts it back to
running. `turn.complete` records the end of a member by its `reason`: `answer` finished, `aborted`
stopped, and `error` or `refusal` failed (`outcomeOf` in `src/core/notify.ts`). With no member
running, `agentsDoneText` builds the one-line text, cut under 200 characters, and the wave is emptied
after the send. The call carries `key: "agents-done"`, `delayMs: 60_000` and
`untilBack: true`, so a host holds it a minute and drops it when the person returns; a terminal
ignores all three and raises it at once. The first spawn of a wave calls
`$.ui.cancelNotify("agents-done")` to take back a held one. Every call is awaited in a try/catch
that logs.
`OMCA_DISABLED_HOOKS=notify` turns the feature off.

`report-receipts` adds to a subagent's report what OMCA saw its tool calls do. Its `tool.call` post,
on the `{ agentId: /./ }` registration beside `agents-tracker`, keeps a module record per agent of
the calls that ran (a refused call adds nothing): the files a successful `Edit`, `Write` or
`NotebookEdit` named, its last verification command through `shellReceipt` with the exit code from
an error's `Exit code N` line (failed with no code when a successful result carries
`hiddenRunFailure`), and whether evidence was logged after that check: the server's recorder logs
a plain check (`plainCheckType`) that finished with a known exit code, and a successful
`evidence_log` covers any other. `agents-tracker` marks a delegation's evidence logged by the same
rule. Its
`agent.report` post appends one `[OMCA receipt]` line when the agent edited a file or ran a check
(`receiptLine` in `src/core/report-receipt.ts`), and the `[POOR AGENT OUTPUT]` advice when a
`completed` report other than `web-fetch`'s is empty or a stalled opening. `agent.report` fires once
per report, for background and foreground agents and again after a `SendMessage` resume, in `-p` and
in a terminal, also where `sec-default` is seated (probed on 2.1.330); a hook that throws leaves the
report as the agent wrote it, so the registration carries no `.catch`. The record misses edits made
through Bash and calls before a mod reload, which is why the line says what OMCA saw.
`OMCA_DISABLED_HOOKS=report-receipts` drops the receipt and `empty-task-response` drops the advice,
which on the server also covers the refusal of a subagent's first empty hand-back.

`task-rows` appends one `system` row named `oh-my-claudeagent.taskrow` with `$.session.append` at the
`turn.complete` of a main turn that changed a run's tasks, found by comparing the `tasks` atom at that
turn's `turn.start` with the atom at its `turn.complete`, after `task-list` has read the list. A subagent's
turn appends none. The model never reads a `system` row. Its text is the plain form of the change line and
its `data` is `{ summary, changes }`, so the transcript file keeps the row and a resumed session draws it
again. The turn that completes the run's final task adds `receipt` to that data: the tasks done in each
stage and, counted from the turn in this process that first started one of its tasks, the checks, agents, time and
cost. A row with a well-formed `receipt` draws as a card, any other as the change line. The terminal draws it at `ui.render` for `{ plugin: "oh-my-claudeagent", component: "taskrow" }`,
directly under the turn line, from `data` alone, with no atom read. The draw checks the shape of `data`
first, since the transcript is editable, and passes on a bad shape. A remote surface and a bad shape keep
the engine's dim text line.

`keyword-paint` underlines what the server's `keyword-detector` would match in the draft, from the
same `keywordSpans` reader in `src/core/keywords.ts`, only with `enableKeywordTriggers` on and that
detector's switch off. A `prompt.edit` answer carries the runs as typing goes on, and `prompt.change`
repaints with `$.prompt.read` and `$.prompt.paint` for a write no edit carries, as a recalled entry
or an undo. It notes a mode at `prompt.submit` as the detector announces it, once a session, and
stops marking it. A rejected `$.prompt.paint` leaves the draft as it stands.

`server-check` also keeps a `$.ui.status` line while the `omca` server is not connected, which the
engine draws under the prompt as `⚠ oh-my-claudeagent: ...`. It follows the engine's `servers` value
through a `state.set` hook on `{ plugin: "engine", key: "servers" }` that passes the write on
unchanged. OMCA's entry is the one named by the `server` field of the latest connected `mcp.connect`
answer, else `plugin:<plugin name>:omca`, never a suffix match. While a warning is pinned and no ask
runs, a change that lists no such entry asks one `mcp.connect` for the name the session runs the
server under; a connected answer records it and clears the line. `connected` clears a pinned line;
`failed`, `needs-auth` and `disabled` warn once, with the message from one `mcp.connect`, which never
dials a failed server; `pending`, or no entry while nothing is pinned, does nothing. Each main
`turn.start` reads the value through `host.engine.servers` and asks the engine again when it is
`undefined`, where the host serves none, or when it and the pinned line disagree, as after a connect
the engine refused. It asks from a `$.clock.after` timer and one ask at a time,
so a server that hangs while it connects holds up no turn. The answer is the session's state, and a
failed server stays failed until `/mcp` reconnects it.

`agents-tracker` also owns the agent page that `tabs/agent-page.ts` draws on the Agents tab: a
Button keyed `open-<agent id>` on each lane opens it, and `b`, `c`, `r` and `v` go back, copy the
brief, reload and put the agent's transcript in the main view (`v` reads "Back to main" while that
agent is in view). Its one `tool.call` registration matches `{ agentId: /./ }`, so only a subagent's
call reaches the mod and a main-loop call never does. It appends the call and its outcome to a
module-level map, with no state write. The `pages` atom is written only when a page is opened, on
`r` and at the agent's `turn.complete`, from `$.session.messages({ agentId })` and that map; a
denied read keeps the page already stored, or else the stored prompt, and the map's calls or else
the stored ones. A page holds at most 8 KiB of brief, 120 calls and 4 KiB of reply, and records when it
was written. The atom keeps the 20 most recently written pages, and the least recently written go
until its JSON is at most 90,000 characters, the page being read last; a page too large alone drops its oldest calls.

The `agents`, `lanes`, `pages`, `notices` and `runs` atoms last with the transcript (`lasts: "transcript"`
on every write), so `--resume` brings them back. When an agent spawns or finishes, `agents` and
`lanes` keep every open row and the newest finished rows that fit 80,000 characters in each, and
drop the same agent ids from both. A kept value comes back as an engine `state.set` before
`session.start`; the mod's `state.set` hook on the five keys denies one that lacks its atom's shape
(`isKeptShape`), so it reads as `undefined`, and passes OMCA's own writes unchecked. No kill switch
or resolved session guards that check. A rewind brings the value back as it stood at that message,
so `keepLive` writes back this process's own row, lane and page of each agent the value names. After a kept `agents` value lands, and at each
`session.start`, `reconcile` marks `gone` a row whose agent the engine does not list, ended at the
row's `activeAt`, its last step.
An `agent.spawn` carrying `resume` whose agent already has a row reopens that row and lane instead
of building new ones: the row goes back to running with no end time and keeps its start, tokens and
cost, the lane keeps its prompt and call count and clears its tool, output and result, and a
module-level map holds the row's tokens so the next completion adds its usage to them. The engine's
cost starts over in a new process, at `/resume` and at a branch, but not when the mod reloads, so
`costOf` adds what the agent had reached before, less the figure the engine still holds, and the page's stored calls go back into the calls map. `metrics`
rewrites that agent's record as running with the same tokens. A record's `evidence_logged` comes
from the row's `evidenceLogged`, which `agents-tracker` sets when that agent's own `evidence_log`
call succeeds on `tool.call`, and a reopened row keeps it.

`mascot-player` animates the mascots. The art is `src/core/sprites.ts`, ten characters on a 24 by 24
grid with eight tool poses each, and a terminal gets a frame as an `Image` of PNG bytes that
`src/core/png.ts` writes at a whole number of screen pixels to a sprite pixel, in a box `spriteBox` fits
to the cell size the terminal reports. `pictures.ts` blits the first picture after it was drawn: a
refusal that names the alt means the terminal draws none, and from then on a mascot is the 15 by 4
`Raster` mini of `src/core/mascots.ts`. The picture previews under tool groups share that answer. The
ASCII tier and a screen reader draw no mascot.

`show` records the box each drawing laid out, so a blit matches what is mounted. On a terminal the
pane's tick and its open paths call `ensure`, which starts one `$.clock.every(LOOP_MS)` timer while a
laid-out agent works. Each tick advances a module-level frame counter and awaits a `$.ui.blit` of each
shown working mascot, and a denied blit is a mascot that is not mounted. The render hooks pass `frame()`
to `kit.mascot`, so a redraw lands on the frame the blits are at. The timer ends when no shown agent
works, the pane closes or the surfaces lose `terminal`; it also stops while the pane is paused, with
the pane's 1 s tick: `pane.ts` keeps `isIdle` (`session.state` status `idle`; a session that reports
no state is not idle) and `isBlurred` (the engine's `focus` is `blurred`; `unknown` is not), read at
`session.start` and when the pane opens and followed by the `session.state` and engine `focus`
`state.set` hooks. Either one cancels both timers and `start` and `ensure` do not restart them; the
`turn.complete` refresh keeps running, and the pane's `isOpen` flag says whether it is open. When both
clear on an open pane, one refresh runs at once and then the tick starts again, and the mascots with it
once a drawing has laid them out. A stop from the timer's own tick redraws the pane once, so a blit in
flight never outlasts the still frame. It writes no atom and a `ui.render` hook never starts it. No
timer runs on a remote surface: Desktop draws a still Svg, since it rebuilds every site on each state
write and would restart an animation, and the other remote surfaces animate one round of the Svg by
themselves.

The UI kit (`ui.ts`) always sends the typeset props. Its `Text` sends `weight: "semibold"` in
place of `bold: true`, and on a remote surface `Run` sets `mono` on its container and every span,
a `Text` outside `Run` that holds a digit sets `tabular`, and the row gaps of the pane and its
tabs and the band's button gap are the named steps `"md"` and `"lg"` in place of cells. The
terminal keeps its cell gaps. `resolveSession` (`host.ts`) does not read the engine version.

The pane's `ui.scroll` hook reads its committed layout (`regions.ts`). Each terminal drawing
collects its own on `view.layout`: every scroll region and every list that draws its own window,
with its rect in the tab's rows and columns, the rows above the tab and the gutter before it, the engine's offset it
drew at, whether the pane padded the tree, and the rows the tree takes. The drawing commits it in
one assignment when it finishes, and one that started earlier never replaces a newer commit,
because the engine raises `ui.render` and `ui.scroll` concurrently and a drawing awaits its tab.
Region offsets are module state that outlives drawings. A wheel tick, the one event that carries
`pointer`, moves only what is under it: a region by `by` rows, else a list by `by` rows, each
clamped and taking the tick at its end. Over nothing it reaches the engine only while the tree is
taller than the body by more than the padding row, and is taken with no effect otherwise. Routing
never reads the size of `by`, since the engine merges ticks in flight into one move. The scroll
keys carry no `pointer` and keep their own routing: the tab's list, then the aimed or first
overflowing region, a row, a page (`bodyRows`) or an end (`contentRows`) at a time.

## Current runtime contract

- `refusal-recovery` handles only interactive, user-origin main turns whose structured
  `turn.complete` refusal category is `reasoning_extraction`, which reaches the mod only after
  Claude Code's own once-only retry was refused too. It queues one plugin-authored follow-up
  after completion asking for conclusions, evidence and actions in place of reasoning,
  preserves the refusal result, and does not recover the follow-up's own turn. A new user
  prompt or edit cancels a follow-up before it is queued; competing turns after queueing are not
  recovered. Every other category (`cyber`, `bio`, `frontier_llm`) is left to the person, and
  `OMCA_DISABLED_HOOKS=refusal-recovery` turns the feature off. The engine validator allows
  `prompt.submit` only through the Host binding in `register.ts` and this feature;
  every `model.*` call, `http.fetch` and `store.*` remain forbidden.

- `UserPromptSubmit` and `UserPromptExpansion` route to the server's `keyword-detector` and
  `slash-mode-detector` handlers, and both to its `guidance` handler, which injects the
  guidance template, the session id and the context of an open run the session took on, on a
  session's first prompt, but not on a resumed session's.
- The mod and the server each report when the other is missing. At `session.start`, on a change of
  the engine's `servers` value that shows OMCA's entry `failed`, `needs-auth` or `disabled` while no warning is
  pinned, and at a main `turn.start` where that value is `undefined`,
  the mod's `server-check.ts` asks the engine to connect the `omca` server and, when it finds it not connected, writes one line
  to the transcript: that bun is not on PATH, or the engine's reason with a pointer to `/mcp`.
  On the launch session's first prompt, the server's `mod-notice` handler answers with a
  `systemMessage` when the mod has written no marker for the session since the server started. It judges only the launch
  session, the one the server's own environment names. `OMCA_DISABLED_HOOKS=mod-notice` silences
  the server's line.
- `SessionStart` for `clear` or `compact` routes to the server's `session-start` handler,
  which re-injects that context after a compaction and hands it back to the next prompt
  after `/clear`. The mod registers no `session.compact` hook: tasks persist across compaction
  natively, so its summary has nothing to restate.
- `SubagentStart` routes to the server's `subagent-context` handler.
- `Stop` routes to the server's `stop-gates` handler, which runs task continuation and the drift
  guard in that order and answers with the first block. `OMCA_DISABLED_HOOKS=stop-gates` turns off
  both; `task-continuation` or `drift-guard` turns off one.
- The destructive-command guard lives in the mod, on `tool.check` for Bash, PowerShell and Monitor
  (whose commands are bash: Monitor needs Git Bash on Windows)
  (`hooks/bash-guard.ts`, with its patterns in `src/core/destructive.ts`, the shell state it reads
  in `src/core/shell-state.ts` and the repository reads in `src/core/git-state.ts`). It denies or
  stays silent: it never asks. A recursive removal whose target is the filesystem root, home, the
  working directory, or a directory directly under root or home is denied, with a reason that
  names the cause. The target is read the way the shell expands it: a variable the command
  assigns in a statement of its own takes its value, one it does not set reads as empty, `${VAR:?}`
  is never empty, `$(mktemp ...)` is a temporary path, any other substitution is unknown, a glob
  after `cd dir &&` is judged in `dir`, and a redirection is not a target. Any other recursive
  removal runs. `git reset --hard`, `git checkout .`, `git restore .`, `git clean` and
  `git stash drop` or `clear` are denied only when the repository they run in holds work they
  would discard: the guard runs `git status`, a `git clean --dry-run` or `git stash list` there
  through `host.process.run`, and denies when such a read fails. A force push to the default
  branch and `git commit --no-verify` are denied outright, and every other git command runs. The
  default branch is the one `origin/HEAD` names, or `main` and `master` when it names none, read
  from local refs. `OMCA_DISABLED_HOOKS=bash-guard` turns the git rules off and never the
  catastrophic deny. An MCP tool's call gets the removal rules alone, on the commands in its
  `command`, `cmd` and `commands` (with `args`), in `script` unless its `language` is another one, and
  in `code` when it is a shell, judged from the directory the call names (`sentTo`). A call that names a
  container or a host is left alone. A server can run anywhere, so the git rules, which read the
  session's repository, do not apply, and OMCA's own tools are left out, since `evidence_log` takes a
  command as text.

  The patterns match at any command position: string start, after a separator, or inside a
  subshell or command substitution, behind wrappers such as `sudo`, `env`, `command`, `timeout`
  and `xargs` and `VAR=value` prefixes. `rm` options and the options of `git reset`,
  `git restore`, `git checkout`, `git clean` and `git commit` count wherever they stand before `--`. The guard also reads
  commands handed to another interpreter: `bash -c`, `sh -c`, `eval`, a heredoc fed to a shell,
  `pwsh -Command`, `cmd /c` and `Invoke-Expression` with a literal string. Anchoring on command position keeps a literal
  mention out of scope, since the `rm` in `grep -rn "rm -rf" scripts/` follows a quote rather than
  a separator. `tool.check` runs before every Bash, PowerShell, Monitor and MCP call in every permission mode. The platform's critical-path check on `rm`
  and `rmdir` asks in the terminal or denies in auto mode, and the classifier does not review
  those removals. That check covers critical paths only, while the guard also covers the
  git commands that discard work, force pushes and `--no-verify`, so it must not be deleted
  as duplicated platform behavior.
- `tool.check` never returns an allow, because an allow there skips the auto-mode classifier.
  No OMCA hook returns an allow on any event: hooks deny, ask or steer, and allow decisions come
  from the permission rules in the user's settings. Nothing is registered on `PermissionRequest`.
  That event fires for a call that cannot prompt, such as `-p` outside `dontAsk`, which the
  platform would otherwise auto-deny, so a hook allow there would run a command the platform
  refuses. To cut prompts for a tool the user trusts, point them to an allow rule in settings or
  to `/fewer-permission-prompts`.
- Claude Code owns the hook lifecycle. OMCA supplies the mod's module and the
  `type: mcp_tool` handlers whose `tool` is `omca_hook`, and every registered handler is of that
  type. Start-up pruning runs in the server process, outside any hook.
- Engine surfaces the mod declines, so a later sync does not raise them again. `$.theme` (its
  `set` backdrop) is decoration for desktop and mobile with no OMCA state to show. `$.model`
  (`fork`, `complete`, `classify`) has no use because the mod makes no model call of its own, so no
  request is billed outside the conversation, and the engine validator asserts the mod's `calls:`
  line holds no `model.*`. `ui.offer` stays unregistered: it
  rewrites Claude Code's own upsells, hints and prompt suggestions, and OMCA has none to change.
