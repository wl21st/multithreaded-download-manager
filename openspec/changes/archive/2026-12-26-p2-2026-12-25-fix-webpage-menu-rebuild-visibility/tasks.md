# Tasks

## 1. Reproduce the stuck rebuild flag

- [x] 1.1 Move the `setupWebpageContextMenu` probe from `tests/unit/shared-state-followups.test.ts` into `tests/unit/webpage-menu.test.ts` as a real test with a `menus` object that has no `remove`, and verify that the visibility change produces no `menus.update` call on the current code. Verified: the case fails on HEAD with 0 updates.
- [x] 1.2 Verify that `whenIdle()` returns a settled promise but the visibility path still skips updates, showing the flag is set after the rebuild has completed. Verified in substance: the same-tick mode change and visibility cases fail on HEAD, and the stuck guard skips every later change. The check uses same-tick calls, which is stricter than a settled `whenIdle()`.

## 2. Fix the flag ordering

- [x] 2.1 Attach the cleanup to the returned rebuild promise with `finally`, so the flag is set before any completion path can clear it, then verify the task 1.1 test passes with one `menus.update` call. Changed: the design uses a synchronous `rebuilding` flag cleared in the loop's `finally` instead, because a `finally` on the promise still drops a same-tick mode change. Task 1.1 passes with one `menus.update` call.
- [x] 2.2 Verify a rebuild that does await `menus.remove` still settles and clears the flag, and that a second mode change during a pending rebuild is still applied. Verified: both guard cases pass on HEAD and after the fix.

## 3. Regression coverage

- [x] 3.1 Remove the todo probe for the webpage menu from `tests/unit/shared-state-followups.test.ts`. Removed. The file had no other cases, so it was deleted.
- [x] 3.2 Run `npm run typecheck` and `npm test`, then verify `webpage-menu.test.ts` and `webpage-menu-paused-task.test.ts` pass. Verified: typecheck and lint pass, and the full suite passes with 392 passing, 0 failing, and 0 todo.

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied.
- Verify the archived result.
