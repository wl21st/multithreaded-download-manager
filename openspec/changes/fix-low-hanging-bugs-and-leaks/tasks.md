# Tasks

## 1. Background Bug & Leak Fixes

- [ ] 1.1 Fix `typeof data === 'string'` to `typeof value === 'string'` in `src/background/task.ts` and verify via `npm run typecheck` and unit test coverage for v1 string network-option coercion.
- [ ] 1.2 Store and clear the 10 s abort `setTimeout` in `src/background/site-handler.ts` (including on synchronous throw or rejection) and fix the `hander` typo; verify with a unit test or fake-timer check showing the timeout is cleared on handler settlement.
- [ ] 1.3 In `src/background/connection.ts`, handle the promise returned by `connection.onStopped(details)` with `.catch(...)` and split `filter.onstop` from `filter.onerror` so normal stream completion does not call `console.warn`; verify via `npm run lint` and `npm test`.

## 2. Panel Consistency

- [ ] 2.1 Update `#clear-completed-tasks` in `src/panel/panel.ts` to call `void backgroundRemote.callTaskMethod(t.taskId, 'remove')` directly (matching `#clear-failed-tasks`) and verify no behavioral regression for completed task removal via `npm run typecheck`.

## 3. Verification

- [ ] 3.1 Run `npm run check` and confirm typecheck, lint, tests, and build all pass cleanly.
