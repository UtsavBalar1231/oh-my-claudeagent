# Plugin evals

Cases for `claude plugin eval` in two groups: the health gate shared by the planning skills, and `context/`, the behaviors OMCA's always-on prompt text is there to produce.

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
