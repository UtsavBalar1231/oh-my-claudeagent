# Native Codex adapter

The CLI runs `run.ts` from the workspace under native shell permissions. Only the
coordinator mutates state. The MCP server starts in the installed package, so
`server.ts` takes the checkout explicitly. Keep its tools and `footer.ts` read-only.
The hook uses the event cwd. Never infer execution mode from permission mode or
a process exit from rendered tool output. Preserve native trust and approval choices.

Skill Markdown is copied by `scripts/build-codex.ts`. A new skill needs an entry
in the builder and a discovery check. Keep state in the versioned session store
and exclude that store from the verification stamp.

`activity.ts` mirrors native checklist and agent events in per-thread snapshots
outside the checkout. Automatic tracking never arms continuation or changes
managed runs. Keep the stock CLI and desktop app unchanged.

`progress.ts` selects the same tasks for the footer and sidebar. Keep
`sidebar.ts` a one-way Markdown projection. Serialize both producers under
the snapshot lock and replace the document atomically. Only the first
eligible checklist requests a native preview. Keep later refreshes silent.

`footer.ts` renders the client's selected status line items under the work row.
`footer-git.ts` caches checkout metadata. Keep optional Git and GitHub lookups
scoped to selected items and off the render path.
