<p align="center"><img src=".github/assets/omca-mark.webp" width="96" alt="OMCA"></p>

# oh-my-claudeagent

**Claude Code, with receipts.**

[![CI](https://github.com/UtsavBalar1231/oh-my-claudeagent/actions/workflows/ci.yml/badge.svg)](https://github.com/UtsavBalar1231/oh-my-claudeagent/actions/workflows/ci.yml)

oh-my-claudeagent (OMCA) is a plugin for Claude Code. You plan a task once, specialist agents carry
it out, and the work counts as done only when a check has passed on the code as it stands.

<img src=".github/assets/omca-loop.webp" width="800" alt="Claude says a task is done while eight tasks are open. With OMCA, a plan is agreed, agents do the work, a destructive command is refused, and the last task closes only after the tests pass.">

The demo uses real Claude Code sessions with scripted model replies.

## Install

You need Claude Code 2.1.337 or later, and [Bun](https://bun.sh) 1.4.2 or later on your `PATH`.

```bash
claude plugin install oh-my-claudeagent --marketplace UtsavBalar1231/oh-my-claudeagent
```

Start Claude Code and run `/oh-my-claudeagent:omca-setup` once. It checks the requirements and offers
two extras, OMCA's status line and its orchestrator as your main agent. You can decline both.
Install [ast-grep](https://ast-grep.github.io) as well if you want structural code search.

OMCA also runs in [OpenCode](docs/usage.md#use-it-from-opencode) and [Codex](#codex).

## How to use it

### For a small change, just ask

Nothing to learn here. Work with Claude as you always do, and OMCA stays in the background:

- **It stops destructive commands.** `rm -rf` on your home directory, `git reset --hard` over
  uncommitted work and a force push to the default branch are refused, in every permission mode.
- **It notes what was checked.** Plain test, build and lint runs are logged with their exit codes. Type
  `/omca` and press `3` to see them.
- **It starts the right skill.** Say "the build is broken", "find the commit that added this" or
  "this test is flaky", and Claude starts the matching OMCA skill.

### For a bigger job, plan it and run it

**1. Plan.** Describe what you want:

```text
/oh-my-claudeagent:plan add rate limiting to the login endpoint
```

The planner reads your code and asks about what it cannot decide for you. Larger plans also get a
gap check and a review. When you approve, the steps appear on Claude Code's own task list.

**2. Run.** Start the work:

```text
/oh-my-claudeagent:start-work
```

Each task goes to an agent suited to it, in parallel where tasks do not depend on each other.
Claude reviews each result and runs its check before it moves on, and it keeps going while tasks are
open.

**3. Watch, if you like.** `/omca` shows each agent with a live trace of what it reads, edits and runs.
`/tasklist` shows the tasks and what each one waits for.

**4. Finish.** The last task is a final check of the whole job. It closes only after a passing
verification of the code as it is now. Edit a file after that check, and it has to run again.

### Handy to know

| When you want to | Do this |
| --- | --- |
| Continue tomorrow | `claude --resume`, then `/oh-my-claudeagent:start-work` |
| Move a run to a fresh session | `/oh-my-claudeagent:handoff` prints the command to use |
| Work in another git worktree | `/oh-my-claudeagent:start-work --worktree <path>` |
| See what the agents cost | `/omca stats` |
| Find out why something is off | `/omca doctor` |
| Turn a feature off | The [switches](docs/references.md#kill-switches) in the reference |

The [usage guide](docs/usage.md) covers each of these in full.

## Screenshots

<details>
<summary>A run, its transcript, the agents, the evidence, the Doctor and the status line</summary>

<img src=".github/assets/hero.png" width="900" alt="Three agents at work beside the conversation, each with a live trace of what it read, edited and ran. One failed a test, fixed it and passed">

<img src=".github/assets/mascots.webp" width="600" alt="The ten agents as 8-bit characters, each working with its own tool">

<img src=".github/assets/tasks.png" width="680" alt="The Tasks tab: the plan as a bar, what runs now, what can start, and what comes later and after which tasks">

<img src=".github/assets/evidence.png" width="680" alt="The Evidence tab: each check's history as bars, then every run with its output">

<img src=".github/assets/receipt.png" width="900" alt="The card at the end of a run: 14 tasks, the checks that passed and failed on the way, the agents, the time and the cost">

<img src=".github/assets/doctor.png" width="680" alt="The Doctor tab with one thing to look at and its reason">

<img src=".github/assets/statusline.png" width="900" alt="The status line with the model, context use, branch and cost">

</details>

## Codex

[Oh-My-Codex-Agent](docs/codex.md) runs in the stock Codex CLI, with Bun and Git on your `PATH`.
Install the published version with these commands.

```sh
codex plugin marketplace add UtsavBalar1231/oh-my-claudeagent
codex plugin add oh-my-codex-agent@omca
```

Start a new Codex session. Review the OMCA commands in `/hooks` and choose **OMCA progress**
in `/statusline`. Ask for a multi-step plan to try the checklist. The read-only `omca_status`
tool reports progress even without the footer. Use the **start-work** skill for a managed run.

Starting with v4.10.2, OMCA shows progress above your selected status fields and requests
the [task sidebar](docs/codex.md#task-sidebar) once per checkout and thread for multi-step
work. In Codex CLI 0.179.0, press `Ctrl+Space`,
release, then press `s` to focus the sidebar. Press `Enter` on **Snapshot** for live updates.
Hide the pane with `Ctrl+Space` then `s` while focused. Progress updates leave it hidden.

## What runs on your machine

- The `omca` MCP server runs on bun, OMCA's mod runs inside Claude Code, and after setup the
  status line runs on bun too. None of them makes a network call.
- Claude Code and OpenCode keep project state in `.omca/`. Codex stores managed runs in
  `.omca/state/codex/` and automatic checklists under `$CODEX_HOME/omca/progress/`.
  Selecting `pull-request-number` in the Codex footer enables GitHub lookups via `gh`.
- Setup changes your Claude Code settings only after it shows a diff and you confirm, and it keeps
  a backup.

The [reference](docs/references.md) lists the hooks, MCP tools, state files and switches, and
[PRIVACY.md](PRIVACY.md) is the privacy policy.

## Documentation

- [Usage](docs/usage.md)
- [Codex installation, task tracking and troubleshooting](docs/codex.md)
- [Reference](docs/references.md)
- [File formats](docs/formats.md)
- [Contributing](CONTRIBUTING.md)
- [Changelog](https://github.com/UtsavBalar1231/oh-my-claudeagent/blob/main/CHANGELOG.md)

## Acknowledgments

Based on [oh-my-openagent](https://github.com/code-yeongyu/oh-my-openagent) by
[@code-yeongyu](https://github.com/code-yeongyu). Its notice is in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## License

MIT
