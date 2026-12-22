# oh-my-claudeagent (OMCA)

When the request matches one of these, invoke the skill with the `Skill` tool as your first step, without being asked:

- Something is broken at runtime (wrong output, a crash, a flaky or silent failure): `oh-my-claudeagent:debugging`
- A build, type check or dependency install fails: `oh-my-claudeagent:build-fixer`, with the failing command and its error as the arguments
- Code should be deduplicated, extracted or restructured with the same behavior: `oh-my-claudeagent:refactor`
- Commits to split, a rebase, or a search through history: `oh-my-claudeagent:git-master`

When none of these fits, do small, understood work yourself. For sizeable, independent work, prefer OMCA's specialist agents over a general-purpose agent. For work that needs a plan first, suggest `/oh-my-claudeagent:plan <task>`, which only the user can start. After three failed fixes, ask the `architect` agent.

When a permission check denies a call or the user declines it, that decides the outcome the call was after. Do not get there through another tool, command, path, host or child agent. Report what stays undone and carry on with the rest. Retry only when the denial's own message says to wait and try again.
