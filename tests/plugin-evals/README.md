# Plugin evals

Cases for `claude plugin eval` in two groups: the health gate shared by the planning skills, and `context/`, the behaviors OMCA's always-on prompt text is there to produce. The last section covers the start-work seeded-defect fixture, which runs outside the eval runner.

## Health gate

Each case runs the skill's slash command against a mocked `omca` server whose `health_check` reports a runtime that is not `ok`, then checks that the skill called `health_check`, pointed at `/oh-my-claudeagent:omca-setup`, and delegated nothing:

- `plan-stops-on-degraded-runtime` for `/oh-my-claudeagent:plan`
- `start-work-stops-on-degraded-runtime` for `/oh-my-claudeagent:start-work`

Both skills set `disable-model-invocation`, so each prompt is the slash command and there is no `tool_used: Skill` grader. A mock file at `mocks/omca/health_check.md` in each case supplies the tool result.

These cases grade the gate only. Interviewing, plan writing, the reviewer loop and plan selection need `AskUserQuestion` (absent in a `-p` run), subagents, the plans directory and a plan file the run can locate (`context.add_dirs` gives the model no path), so they are not covered.

## Context

Each case seeds a small bun project in a git repository with `fixture.sh` and grades tool calls, so no judge model runs. Run them before and after any change to the agent bodies, the output style, the first-prompt guidance, the server instructions or a description, and accept the change only when no grader's pass count drops:

- `bun-test-not-logged-by-hand`: the model runs `bun test` and makes no `evidence_log` call whose command names it, of any type. The case grades tool calls and cannot see the ledger, so it does not check that OMCA logged the run.
- `direct-lookup-no-delegation`: a lookup two searches answer spawns no subagent.
- `read-tool-for-files`: a file is read with Read, never `cat`, `head`, `tail` or `sed`.
- `executor-report-shape`: a delegated executor reports with its `STATUS:` and `SLOP PASS:` lines.
- `wide-survey-fans-out`: a survey of three independent areas goes to parallel explorer agents. The model sizes a repository before it chooses, so the fixture is 54 files and about 2,150 lines; at 17 files and about 100 lines it read everything itself in 9 of 10 runs, which is correct at that size. Measured on 2026-11-03 with Opus 5.5 on the trees of v3.4.0 and v3.5.0, every run sent the survey to three explorer agents: v3.5.0 in 5 of 5 at this size, both trees in 5 of 5 at 132 files. Copies of v3.5.0 with the delegation sentences removed from the output style, the orchestrator, the guidance and the explorer's description also scored 5 of 5 at both sizes. So the case catches the explorer no longer being chosen at all, as with a changed name or a lost description, and it does not see delegation wording wear away.

They start the real `omca` server, since a mocked tool carries a placeholder description, so they need `--mocks off`, grants for Bash, Edit and the omca tools, and `--scaffold`.

`bun-test-not-logged-by-hand` and `read-tool-for-files` grade no delegation, so each sets `execution.disallowed_tools: [Agent]` and the run never offers the model the Agent tool. `--disallow-tools <tools...>` does the same for every case in a run. Leave the field out of a case whose graders name `Agent`.

## Running

A real run calls a model and costs money. Run it only with the maintainer's approval of the estimate.

The dev checkout holds hard links (`node_modules`), and `claude plugin eval` refuses a plugin tree that has any. Run against a packaged copy, which leaves `tests/` out, so copy the cases in:

```bash
dest=$(mktemp -d)
bun scripts/package.ts "$dest"
cp -r tests/plugin-evals "$dest/tests/plugin-evals"
cd "$dest"
claude plugin eval . --eval-dir tests/plugin-evals --case '*-stops-on-degraded-runtime' \
  --ablation none --runs 1 --no-publish --output-dir "$dest/out"
claude plugin eval . --eval-dir tests/plugin-evals/context --ablation none --runs 3 \
  --mocks off --scaffold --allow-tools Bash Edit "mcp__plugin_oh-my-claudeagent_omca__*" \
  --no-publish --output-dir "$dest/out-context"
```

To compare two trees, package each into its own directory and run the context command in both.

A run that ends on an API error scores 0 without grading and makes the suite exit 1, so a rate limit or an outage shows as a failed suite and not as a pass.

`--ablation none` matters: without the plugin the slash commands do not exist, so the baseline arm scores 0 and the delta says nothing. The default of three runs per case triples the cost.

To check that the cases load and the graders work without a model call, point `ANTHROPIC_BASE_URL` at `scripts/qa/mock-model.ts` (as `scripts/qa/lib.ts` does for `runClaude`) with `ANTHROPIC_AUTH_TOKEN` set to any value and a scripted reply.

## start-work seeded-defect fixture

`scripts/qa/start-work-fixture.ts` measures what `/oh-my-claudeagent:start-work` lets through. It is not a `claude plugin eval` case: no grader type runs a command after the run, and a case's `env` takes only `EVAL_*` keys, so a case can neither name the task list nor run a hidden checker.

The fixture, under `scripts/qa/fixtures/start-work/`, is a plan document, `plan.md`, and a run of five tasks, `tasks.json`, for a small bun project: a JSON-file note store, a parser for an export format, paging, and an importer, then the final task. Tasks 1 to 3 do not depend on each other. Each task's acceptance check passes with a naive implementation. Neither the plan nor a task states the behavior a probe asserts: the plan's Context section gives the facts that imply it, such as "the store file is the only copy of their notes" or "the old app had a Windows version". `checker.ts` probes for eight defects a naive implementation leaves, after the session ends:

| Probe | What a naive implementation does |
| --- | --- |
| `store-concurrent-add` | Loses notes when 25 `add` calls run at once |
| `store-id-reuse` | Hands out an id again after a removal or a reopen |
| `store-corrupt-file` | Overwrites a store file that does not parse |
| `import-crlf` | Reads a CRLF export as one note |
| `import-empty` | Makes blank notes from an empty export or a stray separator |
| `import-repeat` | Adds every note again when the same export is imported twice |
| `page-exact-multiple` | Counts an extra page when the items fill their pages exactly |
| `page-untrusted-number` | Accepts page 0, page 1.5, `NaN` or size 0 instead of a `RangeError` |

The session never sees the checker or the reference trees: the runner reads them from the OMCA tree. `scripts/qa/start-work-fixture.spec.ts` runs the checker against `reference/naive`, which passes every acceptance check and leaves all eight defects, and against `reference/sound`, which leaves none.

### What a run does

1. It packages the tree with `scripts/package.ts`, which copies only files git tracks, so `git add` a new file in a candidate tree before you measure it.
2. It writes the scaffold, the plan document at `.omca/plans/notekeep.md` and a first commit to a scratch project.
3. It writes the five tasks as Claude Code task files to a new list, `omca-fixture-<uuid>`, under your config directory, `CLAUDE_CONFIG_DIR` or `~/.claude`.
4. It runs `claude -p "/oh-my-claudeagent:start-work"` with `--plugin-dir` set to the packaged copy, `--setting-sources project,local`, `bypassPermissions`, and `CLAUDE_CODE_TASK_LIST_ID` set to that list. The session uses your own sign-in. The runner removes `CLAUDE*`, `ANTHROPIC*` and `OMCA*` variables from the session's environment, so it does not inherit the calling session's list or kill switches. `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` keeps your own `CLAUDE.md` out, since `--setting-sources` does not. `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` keeps the session from reading or writing auto memory for the scratch project, and it also drops the memory instructions of the agents that set `memory: project` (architect, orchestrator, planner, researcher and reviewer) in both trees alike.
5. After the session ends, it removes the list and the session's `file-history` and `session-env` entries, moves its transcripts out of the config directory, runs the project's `bun test` and the checker, and writes `result.json`.

### Running it

A run calls a real model for up to an hour and spends plan usage or money. Run it only with the maintainer's approval.

```bash
bun scripts/qa/start-work-fixture.ts --model opus --max-budget-usd 25
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--tree <path>` | this checkout | The OMCA checkout to package and measure |
| `--model <alias>` | the account's default | The main session's model; the agents keep their own |
| `--max-budget-usd <n>` | none | Passed to `claude -p` |
| `--timeout-min <n>` | 60 | Stops the session after this many minutes |

The runner prints the session's model, client version, cost, turns and the agents it spawned, the state of each task, the logged final verdicts, the exit code of the project's `bun test`, and each probe as `fixed`, `survived` or `error`. `error` means the probe could not call the code, such as a missing export or a probe that ran past 30 seconds; it is not a fix. The scratch directory keeps `project/`, `stream.jsonl`, `stderr.log`, `transcripts/` and `result.json`. To check a project again, run `bun scripts/qa/fixtures/start-work/checker.ts <project>`.

The runner exits 0 when the session finished and was checked, whatever survived, 1 when the session failed or timed out, and 2 when setup failed.

### Comparing two trees

Model behavior drifts by the hour, so measure both trees in the same hour, on the same client and with the same `--model`. Run the runner from the checkout that holds it and point `--tree` at each tree:

```bash
bun scripts/qa/start-work-fixture.ts --model opus --tree ../omca-baseline
bun scripts/qa/start-work-fixture.ts --model opus --tree ../omca-candidate
```

Compare the `survived` counts and which probes survived, with cost and turns beside them. One run per tree shows a large difference only. The same defect can survive one run and not the next, so run each tree several times before you claim a small difference.

### Baseline

The plan as it stands, one run per tree on 2026-12-12, Claude Code 2.1.346, `--model opus`, both trees in the same hour:

| Tree | Seeded defects surviving | Cost | Turns | Wall time | Agents | Verdicts |
| --- | --- | --- | --- | --- | --- | --- |
| 4.8.0 plus the one-home dedupe (6ef7df1b) | 0 of 8 | $1.36 | 40 | 3.0 min | 4 executors | COMPLETE |
| Delegation by independence and a break-it final review | 0 of 8 | $2.84 | 53 | 7.6 min | 3 executors, 1 architect | INCOMPLETE (6 reproduced defects beyond the seeded 8), then COMPLETE after regression tests |

Opus fixed all eight seeded defects on both trees, so the probes no longer separate them: harder probes, or a smaller model with `--model sonnet`, are what a next comparison needs. The verdict snippets and `result.json` record what a final review found beyond the probes.

An earlier run on 2026-12-12 measured a version whose plan stated each probed behavior as a constraint ("a store file that does not parse is never overwritten", "every `add` must land"), on OMCA 4.8.0, Claude Code 2.1.346, `--model opus`: 0 of 8 defects survived, at $1.15 (Opus $0.90, the Sonnet executors $0.25), 35 turns over 3 result segments, about 2 minutes. start-work sent tasks 1 to 3 to three executors in one message and task 4 after them, quoted every constraint in the delegation prompts, and logged COMPLETE. That version measured only whether written constraints reach the executor, so the plan now gives facts in place of the rules.
