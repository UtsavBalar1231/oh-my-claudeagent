# OMCA file formats, version 1

This page describes the formats OMCA reads and writes across sessions: plan documents, the task metadata it reads from Claude Code's task list, the evidence ledger and notepads. Each section ends with a worked example.

The ledger and the notepads are written only by the `omca` server's tools (`evidence_log`, `notepad_write`, `notepad_compact`) and its verification recorder, which logs each check run it sees. Every write replaces the whole file atomically under a lock file beside it, so a reader never sees a half-written file. No hook stops a direct edit, and a file edited into an unreadable shape stops the gates that read it. A plan document is the exception: you or the model write it, and OMCA never reads it. The tasks belong to Claude Code, which writes them; OMCA only reads them.

One JSON Schema (draft 2020-12) describes the ledger:

- [`evidence-ledger.v1.schema.json`](schemas/evidence-ledger.v1.schema.json)

The schema describes what the writer emits. The reader is more lenient, and the sections below say where.

## Versions

The ledger carries `"version": 1` as its first key. A file without `version` reads as version 1. Any other value is refused, and the refusal names the value it found.

## Plan documents

A plan is a Markdown file anywhere on disk. The planner writes plans to the plans directory (`plansDirectory`, else `plans/` in `CLAUDE_CONFIG_DIR`, or `~/.claude`) or to `.omca/plans` under the project for a project-local plan; `plansDirectory: ".omca/plans"` makes the second the default. `.omca/` is gitignored. Its headings, tables and prose are free-form: nothing about a plan is parsed, and no check reads or refuses a plan file. A run's progress, next task and completion come from the tasks, never from the document.

## Tasks

A run is a set of tasks in Claude Code's task list. Claude Code stores each task as `<config dir>/tasks/<list id>/<id>.json`, where the config dir is `CLAUDE_CONFIG_DIR` or `~/.claude`. The list id is `CLAUDE_CODE_TASK_LIST_ID`, which the mod sets at session start when nothing has, to the session's id, so each session keeps a list of its own whose tasks outlive `/clear`. A session that `claude --resume` or `/resume` brings back returns to the list its mod marker records as `own_task_list`, or, when that is null, to the list someone else named that it used. A marker without `own_task_list` is an older OMCA's, from when every session in a checkout shared one list, so a session resumed from it takes its own. A `claude` started from inside a session also takes its own when the mod named the session's list: the inherited `OMCA_TASK_LIST_OWNER` names the session the list was named for. A list someone set is inherited as it stands. A session resumed from a marker that names the old checkout-wide list as the one it used takes its own as well. Claude Code deletes a list's files seconds after its last task completes.

OMCA reads these fields of a task file: `id`, `subject`, `description`, `activeForm`, `status` (`pending`, `in_progress` or `completed`), `owner`, `blocks`, `blockedBy` and `metadata`. A file that is not JSON, lacks `id`, `subject` or a known `status`, or carries `metadata._internal` is not a task. Three `metadata` keys are OMCA's:

| Key | Type | Meaning |
| --- | --- | --- |
| `run` | string | The run the task belongs to. A task without it is not part of a run and no OMCA gate reads it |
| `final` | `true` | The run's last task. It cannot close until a `final_verification` entry for it is logged |
| `blocked` | string | Why the task was given up on. It closes the task without completing it |

On a run's final task, `metadata.worktree` names the git worktree the run works in, which `/oh-my-claudeagent:start-work --worktree` sets. The final verification then records that worktree's code, and completing the task compares against it. A path git does not list as a worktree of the repository is refused.

Any other `metadata` key is shown as plain text on the task's page in the Tasks pane.

### Open, closed and blocked

A task is open when its `status` is not `completed` and it has no `metadata.blocked`. A blocked task is closed for what runs next and is never counted as done. It stays blocked when its `status` is `completed`, which is how `/oh-my-claudeagent:start-work` leaves it at run close. A task is held back by each id in its `blockedBy` that names a task still open.

| Question | pending or in progress | completed | blocked |
| --- | --- | --- | --- |
| The task-continuation gate counts it as remaining | yes | no | no |
| Candidate for the next task | yes, when nothing holds it back | no | no |
| Counted as done | no | yes | no |
| Releases a task that waits on it | no | yes | no |

### The final task

The last task of a run carries `metadata.final: true`. Marking it completed is refused until the ledger holds a `final_verification` entry with `exit_code` 0 that names it: `task_id` equal to its id, `run` equal to its run and `task_list` equal to its list. Task ids start again on each list, and Claude Code and OpenCode share one ledger in a checkout, so an id alone could name another list's task. A run is closed when it has a task and none is open. While the final task is open, the task-continuation gate holds the stop, and the gate stays silent for a closed run.

### Example

```json
{
  "id": "2",
  "subject": "Wire the order summary panel",
  "description": "Add the panel to the payment step and cover it with a test.",
  "activeForm": "Wiring the order summary panel",
  "status": "pending",
  "blocks": ["3"],
  "blockedBy": ["1"],
  "metadata": { "run": "checkout-redesign" }
}
```

The run's last task, which a passing `final_verification` for id `3` closes:

```json
{
  "id": "3",
  "subject": "Run the full suite and record the verdict",
  "status": "pending",
  "blocks": [],
  "blockedBy": ["2"],
  "metadata": { "run": "checkout-redesign", "final": true }
}
```

A task given up on states why:

```json
{
  "id": "4",
  "subject": "Migrate the legacy export",
  "status": "pending",
  "blocks": [],
  "blockedBy": [],
  "metadata": { "run": "checkout-redesign", "blocked": "the export service is not reachable from CI" }
}
```

## Evidence ledger

The ledger is `.omca/evidence/verification-evidence.json`. Two writers append to it through the same locked writer: the verification recorder, which logs a plain check it recognizes when it finishes, and `evidence_log`, which records final verdicts and every check the recorder does not log. It is append-only and never cleared automatically. Its schema is [`evidence-ledger.v1.schema.json`](schemas/evidence-ledger.v1.schema.json).

### Document

| Key | Type | Meaning |
| --- | --- | --- |
| `version` | `1` | Written first. Optional when reading |
| `entries` | array | One object per logged run, oldest first |

The writer keeps any other top-level key it finds and writes `version` first.

### Entries

| Field | Type | Written | Meaning |
| --- | --- | --- | --- |
| `type` | string | always | One of `build`, `test`, `lint`, `manual`, `final_verification` |
| `command` | string | always | The command that ran, cut to 2,000 characters |
| `exit_code` | integer | always | The real exit code. For `final_verification`, 0 records COMPLETE |
| `output_snippet` | string | always | Relevant output, cut to 2,000 characters |
| `timestamp` | string | always | UTC at seconds precision, for example `2026-10-02T12:05:00Z` |
| `verified_by` | string | only when not empty | The agent or person that verified, cut to 200 characters |
| `task_id` | string | only when not empty | The id of the task a `final_verification` entry closes |
| `run` | string | on a `final_verification` with `task_id` | The run of that task. `evidence_log` reads it from the task list, and refuses a `final_verification` without a `task_id` or with one that is not a final task there |
| `task_list` | string | on a `final_verification` with `task_id` | The list that holds that task: Claude Code's list id, or `.omca/state/tasks` for OpenCode |
| `tree` | string | in a git repository, when git finishes | The tree hash of the working directory as `git add -A` would record it, computed by the server with a scratch index, object directory and git-lfs storage. Claude Code's `.claude/worktrees` and `.claude/agent-memory` directories do not count. It is absent outside a git repository, and when git is not installed or fails. A caller cannot supply it |
| `worktree` | string | when the run's final task names one | The git worktree `tree` was computed in. Absent, `tree` covers the checkout that holds the log |
| `tree_unfinished` | boolean | in place of `tree`, when git does not finish | Always `true`. One git call took over 3 seconds, so the entry does not say which code it covers. An entry with neither field was logged where git had no stamp to give, by the recorder, or by an older version |

Lengths are counted in characters, not bytes. `evidence_log` rejects an unknown `type` and a non-integer `exit_code`.

A plain check is one line whose last `&&` segment starts with a runner the recorder knows, such as `just test`, `bun test`, `pytest` or `tsc`, with no pipe, `;`, `||`, background `&`, heredoc, `$(` or backticks, and not a form that runs nothing such as `--version`, `--help`, `--collect-only`, `--no-run` or `--list`; output redirection to a file is allowed. Only such a command's exit code is the check's own. For any other command that names a runner the recorder writes nothing and tells the model to run the check plainly or log it with `evidence_log`. A runner the recorder does not know, such as `python -m pytest`, `npx vitest` or `mvn test`, or one behind an environment assignment or a wrapper such as `timeout`, is not logged either.

An entry the recorder writes has `type` `test`, `lint` or `build` from the last runner (a typecheck such as `tsc` or `just typecheck` is a `build`, and a runner that checks everything, such as `just ci`, is a `test`), the line of the command that ran the check cut to 200 characters, the exit code, the last 2,000 characters of the output (the error text on a failure) with secrets masked, and `verified_by` set to the subagent's type or `main` for the main conversation. It has no `tree`. A command still running in the background has no exit code yet, and neither has an interrupted one, so the recorder writes nothing for them. The recorder waits at most 3 seconds for the ledger lock. The OpenCode adapter writes the same entries from its tool hook, with `verified_by` set to the agent, `origin: "observed"` and a `provenance` object, and skips the plan agent's runs. `OMCA_DISABLED_HOOKS=verification-recorder` turns the recorder off in both.

### Reading

One reader parses every ledger. It refuses text that is not JSON, not an object, whose `entries` is present and not a list, or whose `version` is present and not 1. It returns the well-formed entries in file order and skips the rest. An entry is well-formed when `type` is a known type, `command` is a string, `exit_code` is a number and `timestamp` parses as a date. A missing `output_snippet` reads as empty. A skipped entry stays in the file, because the writer preserves every entry it reads.

`evidence_log` throws an error that names the file and writes nothing when the reader refuses the existing ledger. Move the file aside to keep logging. A missing file starts a new ledger. A document with no `entries` key is accepted by the writer, which adds the list, and counts as holding no entries in the TaskCompleted check below.

### Rotation

When the server starts, and before every append, the live ledger is checked. If the file is over 1 MiB or holds more than 1,000 entries, all but the newest 500 entries move to `verification-evidence.<yyyymm>.json` in the same directory, named for the current UTC month. The archive is written first, so a crash duplicates entries and never loses one. An archive has the same format as the ledger, with `version` first, and a month's later rotations append to it. The gates and `evidence_read` read the live file only.

### What the gates accept

- **Task continuation gate.** A session that took a run on, by starting or closing one of its tasks, cannot stop while that run has an open task, the final task included.
- **Later code changes.** Completing a run's final task compares the verdict's `tree` with the working directory, on Claude Code and OpenCode. A different tree, there or on a later entry, refuses the completion. When the verdict has `tree_unfinished`, or git does not finish at completion, the task completes with a message that the code could not be checked. A verdict with neither field completes with no message. The final task's page and OpenCode's panel show a passing verdict as stale once a later entry carries a different `tree`.
- **TaskCompleted.** Completing a run's final task is refused until the ledger holds the passing `final_verification` entry for it. A missing ledger counts as no evidence, and a ledger the reader refuses blocks with a message. For any task, when the session ran a verification command within the last hour, the ledger must have been modified at or after the time that command finished, give or take 2 seconds, and must hold at least one well-formed entry. A malformed entry beside a good one does not block.

### Example

```json
{
  "version": 1,
  "entries": [
    {
      "type": "test",
      "command": "bun test src",
      "exit_code": 0,
      "output_snippet": "412 pass, 0 fail",
      "timestamp": "2026-10-02T12:05:00Z",
      "verified_by": "executor"
    },
    {
      "type": "final_verification",
      "command": "bun test",
      "exit_code": 0,
      "output_snippet": "418 pass, 0 fail",
      "timestamp": "2026-10-02T12:40:00Z",
      "verified_by": "orchestrator",
      "task_id": "3",
      "run": "checkout-flow",
      "task_list": "3f6c1a52-8d0e-4b7a-9c21-5e4f7a90b1d3"
    }
  ]
}
```

## Notepads

A notepad holds what a plan's work learned. Each plan has one directory, `.omca/notepads/<plan>/`, and each section is one Markdown file in it: `learnings.md`, `issues.md`, `decisions.md` and `problems.md`. A file exists once something is written to that section. `<plan>` is a plan name, which the next section defines.

### Entries

`notepad_write` appends one entry to a section file. An entry is a blank line, the heading `## <timestamp>`, a blank line, the text and a newline. The timestamp is UTC at seconds precision, such as `2026-10-02T10:05:00Z`. Nothing is overwritten.

A reader treats a line as an entry heading when it is `## ` followed by a date and optionally a time: `YYYY-MM-DD`, then `T` or a space and `HH:MM`, with optional seconds, fractional seconds and `Z`. A hand-written heading such as `## 2026-10-02 10:05` is accepted and read as local time. An entry runs from its heading to the next heading, so a line inside an entry's text that has the heading form starts a new entry. Text above the first heading belongs to no dated entry. The tool warns when a section file passes 50 KiB.

### Compaction

`notepad_compact` cuts one section down to 20 lines. It drops whole entries from the oldest end until at most 20 lines remain, counting each entry's heading and text. It always keeps the newest entry whole, even when that entry alone is longer than 20 lines. Text above the first heading counts as the oldest entry. When nothing needs dropping, the file is left unchanged.

After a cut, the section starts with the marker line `[Compacted: N earlier lines removed]`, where N is the total removed by this and every earlier compaction. Each kept entry follows, set off by a blank line. The removed text is not archived anywhere.

### Masking

The file keeps text as written. `notepad_read` masks secrets in what it returns, replacing each with `<masked>`, so masking is display only and never edits the file. The patterns are private key blocks, a `name=value` pair whose name ends in `password`, `passwd`, `token`, `secret` or `api_key` in any case (the name and equals sign stay), a `Bearer` token, an `sk-` key, GitHub and Slack tokens, an AWS access key id, a Google API key and a JSON web token. The pane's Notepad tab applies the same masks and also shows the home directory as `~`. Do not write a secret to a notepad, because the file holds it.

`notepad_read` returns each requested section as `# Learnings`, `# Issues` and so on, followed by the masked text, with `---` between sections. Text past 40,000 characters comes back as the newest content, under a `[TRUNCATED: older entries omitted: read one section or run notepad_compact]` header.

### Plan names

A plan name is 1 to 128 characters of letters, digits, `.`, `_` and `-`, starting with a letter or digit. It must also be a safe file name on Windows: not a device name such as `nul` or `COM1`, with or without an extension, and not ending in a dot. The notepad tools reject any other name.

### Example

A `learnings.md` as written, with the first heading after a blank line:

```markdown

## 2026-10-02T10:05:00Z

The order summary needs the tax total before the discount.

## 2026-10-02T10:40:00Z

The deploy script failed when API_TOKEN=<value> was set in the shell.
```

`notepad_read` returns the second entry with the value masked: `... when API_TOKEN=<masked> was set in the shell.` If a compaction cut a section of 30 lines, made of entries of 12, 10 and 8 lines, it keeps the last two, which hold 18 lines, and the section begins:

```text
[Compacted: 12 earlier lines removed]
```

## Delegation records

The mod writes one JSON file per delegation to `.omca/metrics/<session id>/<agent id>.json`, and the Stats page reads them. A record is written as `running` when the agent spawns and rewritten once when its turn ends.

`estimated_cost_usd` is Claude Code's own `/cost` figure for the agent, read when its turn ends, or `null` where Claude Code lists no cost for the agent. It is an estimate, not a bill, and it includes fast mode, long prompts, the advisor and web search. An agent continued after a `/resume` adds to its earlier figure.

`checks_run` counts the verification commands (build, test, lint and typecheck runners) the delegated agent ran to a known exit code, `checks_failed` the ones that exited non-zero, and `last_check_exit` is the exit code of the last of them, or `null` when it ran none. A check counts only when it finished with a code: a pass is 0, and a failed run reports its code on an `Exit code N` line. A run sent to the background, an interrupted run, a call refused before it ran and an error with no exit line change nothing, so `last_check_exit` keeps the code of the last check that finished. A failure a pipe hid from the exit code (the output reports it, the exit code says 0) counts as run and failed and stores `1`, so it can never read as a pass. Quoted mentions such as `echo "npm test"` are not checks.

`task_id` is the id of the run task the delegation worked on, or `null`. It is set when exactly one task that is `in_progress` when the agent spawns, among those the conversation's own `TaskCreate` and `TaskUpdate` calls wrote, has its subject in the prompt the agent was spawned with. A completed task whose subject the prompt quotes, such as a finished blocker, is not a candidate. `reopened` starts `false` and turns `true` when the main conversation later moves that task from `completed` back to `in_progress` with an update that succeeds; the newest finished record with that `task_id` in the session takes the mark. A first start, a repeat mark on a task already in progress and a failed update mark nothing.

A record written before these fields existed lacks them, and readers treat each as unknown: the Stats page leaves such a record out of its `held` share rather than counting it as a failure.

A record of an executor that finished:

```json
{
  "session_id": "4f1c2d9e-7a3b-4c51-9e2f-0b6d8a1c3e57",
  "agent_id": "a6d9600f011962d93",
  "agent_type": "oh-my-claudeagent:executor",
  "model": "claude-sonnet-5-5",
  "effort": "high",
  "started_at": "2026-11-23T18:13:02.114Z",
  "ended_at": "2026-11-23T18:15:40.902Z",
  "duration_ms": 158788,
  "input_tokens": 48211,
  "output_tokens": 3904,
  "estimated_cost_usd": 0.1356,
  "outcome": "completed",
  "evidence_logged": true,
  "checks_run": 3,
  "checks_failed": 1,
  "last_check_exit": 0,
  "task_id": "4",
  "reopened": false
}
```
