# Tests

Behavioral and integration tests for the plugin. Bun specs (`*.spec.ts`) live beside the
code they cover, such as `servers/`, `src/` and `scripts/`, rather than here; mod tests are in
`mod/`.

## Layout

- `fixtures/mcp/`: JSON-RPC requests and the golden `expected-tools.json` baseline,
  which `servers/omca.spec.ts` and the validator's MCP check read.
- `fixtures/settings/` and `fixtures/statusline/`: the settings files status line setup reads, and
  the recorded payload and output cases of the status line.
- `fixtures/spec-env.ts` and `fixtures/fake-exec.ts`: helpers for specs that spawn a process,
  one for the environment to pass and one for a fake executable that works on Windows.
- `fixtures/until.ts`: `until`, which waits for a condition, and `graceForNothing`, which gives
  something that must not happen a moment to happen.
- `fixtures/slow-git.ts`: runs part of a spec with a `git` too slow to read the working tree.
- `fixtures/canonical-tmp.ts` and `fixtures/plain-output.ts`: the `bunfig.toml` preloads. The
  first gives every spec the long form of `TEMP` on Windows, the second drops `FORCE_COLOR`.
- `mod/`: the mod tests, run by `claude plugin test .`. `mod/visual/` holds the view definitions
  and the recorded captures behind `just visual <view>`.
- `evals/`: eval task definitions for agent-quality checks under `evals/tasks/`, listed by
  `bun scripts/qa/eval-tasks.ts`. `evals/unscored/` holds fixtures whose criteria need judgment,
  and `evals/results/` the trial records and the running turn count. `evals/README.md` has the
  procedure.
- `plugin-evals/`: `claude plugin eval` cases for the planning skills' health gate. They call a
  real model, so they run by hand. `plugin-evals/README.md` has the commands.
- `README.md`: how to run and add tests in each layer. Read it before this file for how-to
  details.

## Conventions

No test passes or fails by its speed, so a loaded CI runner cannot fail one:

- Wait for the event with `until`, never for a fixed time or a number of polls.
- Assert the behavior, not how long it took. Speed is measured with `just bench`.
- A fake program that must be killed outlives every limit a test gives it, and still ends by itself.
- Set no time limit on a test. The runner's `--timeout` only ends a hung one. `claude plugin test` has
  no such flag and ends a test after 5 s, so mod tests take `test` from `mod/kit.ts`, which raises it.
- Pass a clock or a limit into the code under test instead of relying on its default.

The validator's `test timing` check (`just validate --check tree`) refuses sleeps, timers,
elapsed-time assertions, hand-written deadlines and per-test limits.

The state files these tests exercise are written under `.omca/state/` (and
`.omca/evidence/` for the evidence log).
