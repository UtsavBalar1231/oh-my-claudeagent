---
name: start-work
description: Start a work session from a planner-generated plan.
user-invocable: true
disable-model-invocation: true
argument-hint: "[run name] [--worktree <path>]"
---

Call `health_check` first, loading it if needed: `ToolSearch({query: "select:mcp__plugin_oh-my-claudeagent_omca__health_check", max_results: 1})`. Proceed only when `runtime` is `ok`; otherwise repeat `runtime_reason` to the user, tell them to run `/oh-my-claudeagent:omca-setup`, and stop. If the tool is still missing, say OMCA's server is not connected and stop.

# Run execution: start-work

Load the task tools, which are deferred here: `ToolSearch({query: "select:TaskCreate,TaskUpdate,TaskList,TaskGet", max_results: 4})`.

This command runs in the main session at depth 0, so orchestration is real: parallel fan-out to `executor`, escalation to `build-fixer`, `explorer` or `researcher` as needed. A run lives on the session's Claude Code task list, which outlives compaction and `/clear` and comes back with `claude --resume`; a new session starts on its own list unless `CLAUDE_CODE_TASK_LIST_ID` names this one.

The platform's Workflow tool is not a substitute. Its agents never log a verdict and never reach the task list.

## Refusal clause

If the `Agent` tool is not in your tool list (a `--tools`, `--disallowedTools`, or deny-rule restriction removed it), refuse and return. There is no degraded mode. Do not implement tasks directly or attempt a partial execution. Emit this message and return:

```
ERROR: start-work needs the `Agent` tool to delegate a run's tasks, and this session
does not have it. There is no degraded-mode fallback.

Run it from a session where the Agent tool is available:
  /oh-my-claudeagent:start-work
```

## Find the run

When plan mode is active, call `ExitPlanMode` first. Plugin agents cannot set their own `permissionMode`, so delegated agents inherit plan mode and could not edit.

The task tools do not return metadata, so read the runs with OMCA's `task_list` and `task_get`, loading them if needed: `ToolSearch({query: "select:mcp__plugin_oh-my-claudeagent_omca__task_list,mcp__plugin_oh-my-claudeagent_omca__task_get", max_results: 2})`. `task_list` prints each run's tasks under `Run <name>:` and marks its final task `[final]`:

1. Each run whose `[final]` task is open is one open run.
2. Call `TaskGet` on that final task. Its description gives the path of the run's plan document.
3. Leave alone the tasks under `In no run:`.

A run whose `[final]` task is completed is finished, not open. When `task_list` still shows tasks of a finished run as `[closed as blocked]` with an open status, an older run left them, and they keep Claude Code from clearing the list. Complete them as the final task step 7 describes.

Then choose:

- **One open run**: take it.
- **Several open runs**: take the one the argument names, either the run's name or the path of its plan document, whose basename is the run's name. With no such argument, ask with `AskUserQuestion`, giving each run's name and its completed and total task counts.
- **None**: say there is no open run on this session's task list, tell the user to run `/oh-my-claudeagent:plan`, and stop. Add that a run another session started stays on that session's list: `claude --resume` returns to it, and `/oh-my-claudeagent:handoff` in that session prints the command that starts a new session on it. A run an older OMCA kept on the checkout's shared list, a directory named `omca-<checkout name>-<8 hex characters>` under the config directory's `tasks/`, comes back with `OMCA_TASK_LIST_OWNER= CLAUDE_CODE_TASK_LIST_ID=<that name> claude`; pass the same variables again to resume that session. An argument that names no open run gets the same answer, with the open runs listed.

Before the first delegation:

- Read the plan document. It holds the why, the constraints and the tradeoffs. The tasks hold the work.
- Read the run's notepad with `notepad_read(plan_name="<run>")`, loading it if needed: `ToolSearch({query: "select:mcp__plugin_oh-my-claudeagent_omca__notepad_read", max_results: 1})`. `plan_name` always holds the run's name. The `issues` section names the tasks closed as blocked, which `TaskList` prints with their last status.
- Treat an `[in_progress]` task the notepad does not close as interrupted. Check what the working tree already holds for it, then delegate it again with that state in the prompt.

If `--worktree <path>` is given, run `git rev-parse --show-toplevel` inside the path, and check that `git worktree list --porcelain`, run in this checkout, lists what it printed. When it does, record it with `notepad_write(plan_name="<run>", section="decisions", ...)`, name it on the final task with `TaskUpdate({taskId: "<final task id>", metadata: {"worktree": "<the path git printed>"}})`, so the verdict covers the code in that worktree, and make every delegation prompt target that worktree's paths. When either fails, show the setup command `git worktree add <path> <branch>` and stop: a clone or another repository is no worktree, and the final verification refuses it. Log every entry with `evidence_log` without `working_directory`, since an entry written to the worktree's own ledger does not close the run. A resumed session reads the path back from `decisions`.

Tell the user which run this is and how many of its tasks are complete.

## The loop

1. While the run is open, a task closed as blocked keeps its last status (`pending` or `in_progress`) in `TaskList`, so read the run with OMCA's `task_list`, loading it if needed: `ToolSearch({query: "select:mcp__plugin_oh-my-claudeagent_omca__task_list", max_results: 1})`. It prints `[closed as blocked: <why>]` and `[waiting on #N]`. Take the run's lowest-id tasks that show `[pending]` with no `[closed as blocked]` and no `[waiting on]`. The final task comes last: a task closed as blocked does not hold it back. When `task_list` is missing, take the `issues` section of the notepad as the record of the blocked tasks and skip them.
2. Run tasks together when they do not depend on each other and their files do not overlap. Otherwise run them one at a time.
3. Mark each task `in_progress` with `TaskUpdate`. Delegate it to `executor` with the prompt below, one task per delegation, when it runs beside others in a parallel group or needs its own investigation. Implement a task in a dependent chain yourself when its description already names the files, the change and the acceptance check, then review and verify it exactly as you would an executor's result. Executors never touch the list: a subagent running in the background has no task tools, and subagents run in the background here.
4. Review each result and rerun its checks (see Verify after every delegation).
5. Complete the task with `TaskUpdate` only after that review passes. Never complete a task whose work was not done. Close it as blocked instead.
6. Repeat until only the final task is open, then run the completeness review.

## Delegation prompt

Every delegation prompt carries these five sections. Call `task_get` on the task first: it gives the description and, in `blockedBy`, the tasks it depends on, completed ones included. `TaskList` shows only the title.

```markdown
## 1. TASK
[The task's full subject and full description, quoted verbatim.]

## 2. DONE WHEN
- Paths touched: [the files the description names]
- Behavior: [what the code does afterwards]
- Proof: `[command]` passes, taken from the description's acceptance check

## 3. TOOLS
- [tool]: [what it is for here]

## 4. SCOPE
- [Every requirement the task states: the pattern to follow at reference file:lines, the cases to test]
- [Every exclusion the description states, restated verbatim, and each constraint from the plan document that bears on this task]
- Write the smallest diff that satisfies the task. Validation at trust boundaries, error and data-loss handling, security, and anything the task asks for are never what gets cut.

## 5. CONTEXT
### Run
[The run's name, which is the `plan_name` for `notepad_write`.]
### Dependencies
[What the tasks in its `blockedBy` built]
### Files in play
[The description's paths, plus what already exists at each]
```

Quoting the title alone yields no paths, no acceptance check and no exclusions. Section 1 carries the task as written, and the other sections carry it as instructions, so copying a line into its target section does not replace quoting it. If a description is thin, say so in section 1, so the executor knows the thinness belongs to the task and not to a truncation.

```text
Agent(
  subagent_type="oh-my-claudeagent:executor",
  prompt=`[FULL 5-SECTION PROMPT]`
)
```

Executor runs on `sonnet` at effort `medium`. The `Agent` call's `effort` input is the per-task lever, and it overrides the agent's declared effort for that run. A description with an `Effort:` line goes out with `effort` set to that level. Without one, set `effort` only for a clear mismatch: `low` for a mechanical edit or a lookup, `high` for a change with subtle correctness needs, such as parsing, concurrency or data migration, `xhigh` or `max` only for hard reasoning.

A task whose description leaves a design choice open goes out with `model="opus"` on that one call.

## Results

A subagent's deliverable arrives in the `<result>` block of its `<task-notification>`, or as the Agent tool's return value where the platform ran it in the foreground; those are the only two places a result exists, so never claim a result you have not received in one of them. While an agent is outstanding, carry on with work that does not overlap what it was asked to do.
Do not read or tail the agent's output file: for a subagent it is the full JSONL transcript rather than a plain result, and reading it will overflow your context.

Send a parallel group as several `Agent` calls in one message. The platform refuses a spawn once the session's concurrent subagent limit is reached (`CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`, at least 20 and named in the refusal, not enforced in ultracode sessions), failing with `Concurrent subagent limit reached`, so split a wider group into back-to-back batches and count the agents still running. Each spawn re-establishes context and each report costs a read, so reach for `explorer` or `researcher` only when a delegation needs a fact a few reads of your own cannot supply.

When a deliverable comes back partial or as a bare stub, continue that agent once with `SendMessage` and ask for what is missing. A notice that the agent is waiting on its own background work carries no deliverable yet, so wait for its next notification. One that says a usage limit stopped it means relaunch the task after the limit resets, or report it. One that says a message reached it too late for its result means the result stands; resend the message with `SendMessage` only if it still matters.

Review each deliverable as it lands: reading one executor's diff does not overlap the tasks still running. Hold group-wide steps (the project-level build and test run, the next dependent wave) until every result in the group is in. When waiting is all that is left, say how many results remain and end the response.

## Verify after every delegation

Rerun the description's acceptance check yourself and confirm it passes. Run the project-level build and test suite once the whole parallel group has landed, not after each task: sibling executors edit the same working tree, so a mid-group run reports their unfinished edits as this task's failure. If the group suite fails, set every completed task in the group whose diff the failure touches back to `in_progress` before you delegate anything else, so the list never records as done a task the suite rejects.

Mechanical checks are not review. Subagents self-report, and self-reports are not evidence. After the mechanical check passes, read every file the agent created or modified and check what it claimed against what the code does:

- Does it work as expected, not just "should work"?
- Does it match how this codebase already works (naming, error handling, layer boundaries)?
- Did the expected result actually come out, not a plausible-sounding substitute?
- Were the SCOPE requirements and exclusions honored?
- Did the `SLOP PASS:` cut list leave everything load-bearing in place?
- Is this the smallest diff that satisfies the task? If not, send it back with what to drop.

The executor's report ends with a `SLOP PASS:` line: a per-file cut list with the category of each cut, or `no cuts`, or `docs-only, prose pass applied`. Open each file it names and look at what left. The dangerous cuts are the ones the build and the test suite cannot catch, because nothing exercises them:

- a validation removed from a path no test covers, including anything at a trust boundary
- a `// SAFETY:` or invariant justification removed as "obvious"
- an error branch, a cleanup path, or a data-loss guard removed as "defensive"
- a magic-number derivation comment removed as "restates the code"

If the cut list names one and you cannot point at the test that would fail without it, treat the cut as a regression and require it back before completing the task. `no cuts` still gets a diff read.

A review means you can say what each changed line does; until then, keep reading.

If a QA scenario spawned a resource (process, port, container, temp dir, browser session), confirm its teardown before treating the task as verified.

## Evidence

OMCA logs a plain build, test, or lint command it recognizes when it finishes, yours and each subagent's, with its exit code and the tail of its output. Without evidence, nothing is done. Log everything else with `evidence_log` and its real exit code: a check in a pipe, list or script, a runner OMCA does not recognize, a manual QA scenario, a run sent to the background once it ends, and the final verdict.

```
evidence_log(
  evidence_type="manual",
  command="...",
  exit_code=0,
  output_snippet="...",
  verified_by="executor"
)
```

| Type                 | When                                       |
|----------------------|--------------------------------------------|
| `build`              | Build or compile command                   |
| `test`               | Test suite run                             |
| `lint`               | Linter or static analysis                  |
| `manual`             | Manual QA scenario                         |
| `final_verification` | The verdict on the run's final task        |

Call `evidence_read` before the final report to summarize the results, loading it if needed: `ToolSearch({query: "select:mcp__plugin_oh-my-claudeagent_omca__evidence_read", max_results: 1})`.

## Final task

Once every other task of the run is completed or closed as blocked:

1. Mark the final task `in_progress`.
2. Run the verification the plan document names and the project's own full check. When the document names none, run the project's build, lint and test commands.
3. Review completeness yourself: read the plan document end to end, call `TaskGet` on the run's tasks, read the run's full diff, and check that each requirement was implemented and each exclusion was honored. Hand that review to the read-only `architect` when the full diff no longer fits in your remaining context:

   ```text
   Agent(
     subagent_type="oh-my-claudeagent:architect",
     effort="high",
     prompt="[five-section completeness review prompt: the plan document's path, the run's name, whose tasks it reads with `task_list` and `task_get`, and the diff to read. Output: COMPLETE or INCOMPLETE, each blocker citing the requirement it fails.]"
   )
   ```

4. Have a fresh reviewer try to break the result. A review that checks the diff against the plan finds what the plan names; this pass looks for what it missed. Spawn the read-only `architect` with `effort="high"` and a brief that names the plan document, the run's name and the full diff, and asks it to find defects that change behavior on inputs the code accepts: empty, malformed or oversized input, boundaries, repeated or concurrent calls, and error paths that lose or corrupt data. It reports each defect with a command or input that reproduces it, and skips style. Rerun each reproduction yourself before you count it.
5. Log the verdict, with the final task's id:

   ```
   evidence_log(
     evidence_type="final_verification",
     command="completeness review of run <name>: plan document, tasks, full diff",
     exit_code=0,
     output_snippet="COMPLETE, all requirements met",
     task_id="<final task id>"
   )
   ```

6. Complete the final task with `TaskUpdate`. Completing it is refused until its verdict is logged.
7. Complete each task of the run still closed as blocked, with `TaskUpdate` and `status: "completed"`, and leave its `metadata.blocked` as it is. `task_list` still shows it `[closed as blocked: <why>]`, and it is still never done. Claude Code clears a list about 5 seconds after it sees every task completed, so a task left open here keeps the finished list on screen. A final task closed as blocked cannot be completed without a passing verdict, so a run whose final task is itself blocked clears only when its tasks are deleted.

Claude Code empties the list seconds after every task is completed, so collect the task subjects your report needs before step 6.

A blocker cites a requirement or exclusion that the evidence fails, or is a defect the break-it pass reproduced: the plan's requirements imply the code works on the inputs it accepts. A concern with neither a citation nor a reproduction is a note: it goes in the final report and leaves the verdict COMPLETE.

On INCOMPLETE, log the verdict with `exit_code=1`, then fix the cited gap: set the task it belongs to back to `in_progress`, or, for a gap no task covers, add one with `TaskCreate`, an `activeForm` of two to six words and `metadata: {"run": "<name>"}` and make the final task blocked by it. Review what the fix changed and log a fresh verdict. Re-review at most twice. When the same requirement fails again after that, stop fixing and close its task as blocked.

When the run has tasks closed as blocked, the review still runs over everything that was done, and it must report the run as PARTIAL. A passing review covers only the work delivered. Log `command="completeness review of run <name>: closed with blocked tasks"`, `exit_code=0`, the final task's `task_id`, and an `output_snippet` that names every blocked task and its gap.

A code edit after the verdict puts the verdict out of date. Review and log again after any such edit. Do not report the run finished until the final task is completed.

The final report stands on its own as text, because the phone app and other clients draw none of OMCA's cards. Open with whether the run is finished or partial, then what changed, what proved it and what is left. Completing the final task returns a `[RUN COMPLETE]` note with the run's tasks, checks, agents, time and cost: end the report with those figures in one line. Without the note, leave the figures out rather than estimate them.

## Between tasks

Once a task verifies, delegate the next one in the same breath, without checking in.

After completing each task, write the user a short note: which task finished, what verified it, and what runs next. Claude Code collapses thinking by default, so this note is the only progress a user sees during a long run.

While a run this session took on still has open tasks, stopping continues the session with the next task. A turn that asks the user, or a pause the user asked for, does not count as stalled. These endings stop work you still owe, so do not end a turn on one: a summary that announces the next step, an offer to continue, a list of decisions that block nothing, or a report because a milestone landed. Make the reversible call, note it, and keep going.

Pause only when the run needs clarification that blocks every remaining task, or every remaining task needs something deliberately protected from you (a permission denial, a user's refusal). Say what is protected and what would unblock it; do not route around it.

Every few completed tasks, read the notepad's `issues` section with `notepad_read` and disposition every open entry: add it as a task of the run, defer it with a stated reason, or reject it with a stated reason. The completeness review covers the plan document and the tasks, not the notepad, so an entry left silently unaddressed becomes a gap it will not catch.

| Condition    | Signal                                                  | Action                                               |
|--------------|---------------------------------------------------------|------------------------------------------------------|
| **CONTINUE** | Task passes verification and later tasks are unblocked  | Proceed immediately                                  |
| **BLOCK**    | A task meets a condition under Blocked tasks            | Close it as blocked, carry on with independent tasks |
| **ESCALATE** | Several tasks blocked for one root cause                | The run is aimed wrong: stop, report that cause, and ask the user with `AskUserQuestion` how to proceed |
| **ABORT**    | 3+ consecutive waves with zero net progress             | Stop all work, document state, present to the user, and ask with `AskUserQuestion` how to proceed |

## Failure handling

Before each retry, classify the failure and reduce it to a signature.

- **Class.** A product failure means the code under change is wrong. A harness failure means the environment is: a tool, a network call, a missing credential, a full disk, a test runner that crashed before it ran anything. A harness failure says nothing about the task's code, so do not rewrite working code to answer it.
- **Signature.** The check that failed and its error text, minus whatever differs from run to run: line numbers, timestamps, ports, temp paths, ids. Two attempts with one signature mean the approach is not moving.

A fresh delegation after a failed attempt carries what was tried and why it failed: the exact commands or edits and the observed error. When a relaunched task fails again with the same error, have the read-only `architect` diagnose it before the next relaunch.

A verification failure is never dismissed as a false positive. A rerun that passes shows the failure is intermittent, not that it is harmless. A failure that fails the same way without the run's changes predates the run: name it in the report as pre-existing.

### Blocked tasks

Close a task as blocked when any of these holds:

- Its failure signature repeats on the next attempt, and a different approach is not apparent.
- A third attempt fails, whatever the signatures.
- It needs something this run cannot get: a credential, an external system, a choice that belongs to the user.
- A permission check denied what it needs, or the user declined it. Do this at once, with no retry.

To close it, do both:

```
TaskUpdate({taskId: "7", metadata: {"blocked": "`bun test src/orders` fails with the same parse error after two approaches (product)"}})
notepad_write(plan_name="<run>", section="issues", content="#7 closed as blocked: <the gap>. Tried: <what was tried>.")
```

While the run is open, `TaskList` keeps printing that task with its last status, and its id stays in its dependents' `[blocked by]`. `task_list` marks it `[closed as blocked: <why>]`, and the notepad entry is the record when that tool is missing. Once the final task is completed, the task is completed too, with its blocked reason kept (see Final task, step 7). A task closed as blocked is never done, and work that needs it cannot go ahead. Close each task that depends on it the same way, with `needs task #7`, then continue with the independent tasks. An unattended run therefore reaches the final task and reports what it could not do, rather than stalling on the first gap. The final report names every blocked task, its gap and what would unblock it.

While the run is open, `TaskUpdate` with `metadata: {"blocked": null}` reopens a task.

## Critical rules

- Every delegation prompt carries all five sections, and one task per delegation.
- Run the checks that prove each task. OMCA logs a plain check it recognizes; `evidence_log` records any other check and the final verdict.
- Complete each task immediately after verifying it; do not batch.
- Never trust subagent claims without independent verification.
- Never use `Bash(claude ...)`: use native `Agent(subagent_type=...)`.
