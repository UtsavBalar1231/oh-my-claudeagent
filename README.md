<p align="center"><img src=".github/assets/omca-mark.webp" width="96" alt="OMCA"></p>

# oh-my-claudeagent

**Claude Code, with receipts.**

[![CI](https://github.com/UtsavBalar1231/oh-my-claudeagent/actions/workflows/ci.yml/badge.svg)](https://github.com/UtsavBalar1231/oh-my-claudeagent/actions/workflows/ci.yml)

oh-my-claudeagent (OMCA) runs planned work in Claude Code, [OpenCode](docs/usage.md#use-it-from-opencode)
and [Codex](#codex). A planner turns a task into steps, specialist agents carry them out, and
OMCA records the checks behind each step.

<img src=".github/assets/omca-loop.webp" width="800" alt="OMCA demo">

The demo uses real Claude Code sessions with scripted model replies.

## What it does

In Claude Code, use these commands and controls.

- **Plans:** `/oh-my-claudeagent:plan` asks what it needs, has the plan reviewed and puts the run's
  tasks on Claude Code's task list.
- **Runs:** `/oh-my-claudeagent:start-work` hands each task to a specialist agent and logs its
  checks. A session with open tasks keeps working instead of stopping.
- **Receipts:** the final task completes only after a passing verification names it.
- **Guard:** shell commands that would destroy work are refused, such as `git reset --hard` over
  uncommitted changes or a recursive removal of your home directory.
- **Panes:** `/omca` shows the agents, the evidence and the notepad, `/tasklist` shows the run's
  tasks, and `/omca doctor` checks your setup.

## Requirements

- **Claude Code** 2.1.336 or later with Bun 1.4.2 or later on its `PATH`. The structural
  code search tools also need `ast-grep` (or `sg`).
- **OpenCode** 2.4.5 or later. See the [OpenCode setup guide](docs/usage.md#use-it-from-opencode).
- **Codex CLI** with Bun and Git on its `PATH`. The live sidebar was tested on CLI 0.179.0.

## Install

### Claude Code

```bash
claude plugin install oh-my-claudeagent --marketplace UtsavBalar1231/oh-my-claudeagent
```

Then run `/oh-my-claudeagent:omca-setup`. It checks the requirements and offers to start your
sessions as OMCA's orchestrator and to use OMCA's status line. To try the orchestrator for one
session, run `claude --agent oh-my-claudeagent:orchestrator`.

### Codex

[Oh-My-Codex-Agent](docs/codex.md) runs in the stock Codex CLI.
Install the published version with these commands.

```sh
codex plugin marketplace add UtsavBalar1231/oh-my-claudeagent
codex plugin add oh-my-codex-agent@omca
```

Start a new Codex session. Review the OMCA commands in `/hooks` and choose **OMCA progress**
in `/statusline`. Ask for a multi-step plan to try the checklist. The read-only `omca_status`
tool reports progress even without the footer. Use the **start-work** skill for a managed run.

The [development build](docs/codex.md#try-it-in-isolation) adds a progress row above your
selected fields and requests the [task sidebar](docs/codex.md#task-sidebar) once per checkout
and thread. These changes are newer than v4.10.1. In Codex CLI 0.179.0, press `Ctrl+Space`,
release, then press `s` to focus the sidebar. Press `Enter` on **Snapshot** for live updates.
Hide the pane with `Ctrl+Space` then `s` while focused. Progress updates leave it hidden.

## Quick start

In Claude Code, run the following commands.

```text
/oh-my-claudeagent:plan add rate limiting to the login endpoint
/oh-my-claudeagent:start-work
```

The run lives on the session's own task list, which outlives `/clear` and comes back with
`claude --resume`. To continue it in a new session, start that session on the same list with the
command `/oh-my-claudeagent:handoff` prints, then run `/oh-my-claudeagent:start-work`.

## Screenshots

<details>
<summary>The transcript, the band, the OMCA pane and the status line</summary>

<img src=".github/assets/transcript.png" width="900" alt="Transcript">

<img src=".github/assets/band.png" width="680" alt="Run band">

<img src=".github/assets/agents.png" width="680" alt="Agents tab">

<img src=".github/assets/evidence.png" width="680" alt="Evidence tab">

<img src=".github/assets/doctor.png" width="680" alt="Doctor">

<img src=".github/assets/statusline.png" width="900" alt="Status line">

<img src=".github/assets/mascots.png" width="680" alt="Mascots">

</details>

## What runs on your machine

- The `omca` MCP server runs on bun, OMCA's mod runs inside Claude Code, and after setup the
  status line runs on bun too. None of them makes a network call.
- Claude Code and OpenCode keep project state in `.omca/`. Codex stores managed runs in
  `.omca/state/codex/` and automatic checklists under `$CODEX_HOME/omca/progress/`.
  Selecting `pull-request-number` in the development footer enables GitHub lookups via `gh`.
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
