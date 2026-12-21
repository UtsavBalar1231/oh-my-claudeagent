---
name: start-work
description: Start an approved OMCA plan or resume a paused run in this checkout.
---

Resolve ../../runtime/run.js relative to this skill file. Run it with Bun from the checkout using native shell permissions. Keep plan mode read-only. Report missing permissions or runtime dependencies. Never substitute manual state edits.

1. Read `status`. Use `resume` only when paused and asked to continue. For a new run use `start "title" "first task" "second task"` with one argument per task in dependency order.
2. Mirror runner transitions in the native update_plan checklist when available outside Plan mode. Use `needs 2 1` to declare prerequisites. Use `begin 1`, implement and verify, then `done 1 "what passed"`. Use `block 1 "reason"` for a real blocker. Block its dependents and finish independent work.
3. Keep one coordinator. Only delegate independent work where authorized. Give each native worker explicit file ownership and require evidence. Workers never own the run.
4. Complete or block every task. Review the full diff against the request. Then use `check ci` for just ci, `check test` for just test or `check bun` for bun test. Fix failures and recheck. Use `finish "review findings"` only after verification. Report blocked work as partial.
5. Use `pause` before waiting for input or when checks are unavailable. Stop on cancellation. Never repeat a permission request just to continue existing work.

When asked to end an incomplete run, use `abandon "reason"` while running or paused. Never resume just to abandon. This records the remaining tasks as blocked and preserves the partial outcome. Do not use it to work around a failing check.
