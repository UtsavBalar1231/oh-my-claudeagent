---
name: setup
description: Diagnose the native OMCA plugin and explain optional integration.
---

Check Bun, Git and the Codex version. Check plugin and MCP listings for oh-my-codex-agent and omca_codex. Report any enabled legacy oh-my-claudeagent installation and duplicate hooks. For a version warning, compare codex --version with codex app-server daemon version. Explain how to review changed OMCA commands in /hooks. Leave configuration, credentials, agent roles and trust unchanged. Use plan to design work and start-work to execute it. The runner requires a Git checkout for verified completion.

The package includes optional read-only role templates in ../../roles relative to this skill. Only on explicit request, copy selected omca-*.toml files into the project's .codex/agents directory after checking for collisions. Never replace existing roles or install globally by default. Report exactly which files were added.

Use the normal Codex conversation. Check tools.update_plan.enabled and the OMCA progress provider in /statusline. Explain the native checklist and chat fallback. If the task sidebar says Snapshot, focus it and press Enter for live updates. Never require a separate launcher or terminal.
