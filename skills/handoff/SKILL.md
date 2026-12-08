---
name: handoff
description: Write a self-contained context summary that a new session can continue from.
when_to_use: |
  Use when:
  - Context window is getting long or session quality is degrading
  - Approaching context window capacity
  - User says "handoff", "context is long", or "start fresh"
  - Switching to a new Claude Code session mid-task
user-invocable: true
disable-model-invocation: true
shell: bash
argument-hint: optional notes about what to include
allowed-tools:
  - Read
  - Glob
  - Bash(git status *)
  - Bash(git diff *)
  - Bash(git log *)
  - Bash(git branch --show-current)
  - Bash(printenv CLAUDE_CODE_TASK_LIST_ID)
  - mcp__plugin_oh-my-claudeagent_omca__task_list
  - mcp__plugin_oh-my-claudeagent_omca__task_get
  - mcp__plugin_oh-my-claudeagent_omca__notepad_read
  - mcp__plugin_oh-my-claudeagent_omca__notepad_list
---

# Handoff

Run this on a direct request for a handoff. A long conversation alone is not authorization. Read-only: do not change files or task state, delegate, or create a session.

Write compact, self-contained continuation context: the goal and exact constraints, verified progress, relevant changed files, decisions, blockers, and the next action. Quote requests and explicit constraints accurately; do not invent requirements. Inspect only the status, diff, plan, or notepad details needed to make those statements accurate. Report only the plan this session is working on; do not select another session's plan. Read relevant notepad sections with `notepad_read` when needed.

Separate observed results from assumptions and pending checks. Do not invent task counts, dump metadata or transcripts, include credentials, or imply historical evidence verifies the current checkout. Copy remaining plan tasks accurately. If there is no meaningful work to transfer, say so. Let the user choose whether to start a new session and paste the context there.

## Claude Code

This skill is user-invoked through `/oh-my-claudeagent:handoff`; do not load it automatically. Find a requested plan document in the configured `plansDirectory`, the `plans/` directory of the Claude config directory (`CLAUDE_CONFIG_DIR`, or `~/.claude`) by default, or `.omca/plans`.

A run's tasks live on this session's Claude Code task list; a new session starts on a list of its own. The task tools do not return metadata, so read the list with OMCA's `task_list` and `task_get`, loading them if needed: `ToolSearch({query: "select:mcp__plugin_oh-my-claudeagent_omca__task_list,mcp__plugin_oh-my-claudeagent_omca__task_get", max_results: 2})`. `task_list` prints each run's tasks under `Run <name>:`, marks its final task `[final]`, and marks a task closed as blocked `[closed as blocked: <why>]`. Call `task_get` on an open run's final task: its description names the plan document. Name the run and its open tasks by id and subject; there is no need to restate their descriptions, since the next session reads them from the list.

Read the list's id with `printenv CLAUDE_CODE_TASK_LIST_ID`. To continue the run, the user starts a new session on that list with `OMCA_TASK_LIST_OWNER= CLAUDE_CODE_TASK_LIST_ID=<id> claude`; clearing `OMCA_TASK_LIST_OWNER` keeps the list even in a shell this session started, where the mod would otherwise give the new session a list of its own. In PowerShell the command is `$env:OMCA_TASK_LIST_OWNER=''; $env:CLAUDE_CODE_TASK_LIST_ID='<id>'; claude`. The user then pastes the handoff as the first message and runs `/oh-my-claudeagent:start-work`. Give the start command with the id filled in, in the form for the user's shell. When the variable is unset, the list is this session's own, and `claude --resume` is the way back to it. Do not create the session programmatically.
