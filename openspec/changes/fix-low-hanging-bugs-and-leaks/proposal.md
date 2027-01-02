# Proposal

## Why

Four small, low-risk bugs and resource leaks were identified during codebase exploration: a dead v1 task-migration check, an uncleaned abort timer in `SiteHandlerInvoker`, a floating `onStopped` promise paired with noisy `console.warn` logging on normal `StreamFilter.onstop`, and an indirect `#clear-completed-tasks` call path in the downloads panel. Fixing them now eliminates avoidable timer leaks, unhandled rejection risk, log noise, and dead migration logic without altering intended user-facing behavior.

## What Changes

- **Fix v1 network-option type coercion in `Task.initialization`**: change `typeof data === 'string'` to `typeof value === 'string'` in `src/background/task.ts` so legacy string-typed network parameters are coerced to numbers as originally intended.
- **Clear `SiteHandlerInvoker` abort timeout on settlement**: store the `setTimeout` ID in `src/background/site-handler.ts`, clear it in a `finally` handler when the site handler resolves or rejects, and rename the local typo `hander` to `handler`.
- **Handle `Connection.onStopped` promise and quiet normal `StreamFilter.onstop`**: in `src/background/connection.ts`, explicitly handle the promise returned by `connection.onStopped(details)` (with `void` + `.catch`) and only log via `console.warn` on `filter.onerror` (or error-bearing stop events), not on every normal stream completion.
- **Align `#clear-completed-tasks` with `#clear-failed-tasks`**: in `src/panel/panel.ts`, call `void backgroundRemote.callTaskMethod(t.taskId, 'remove')` directly for visible completed tasks instead of routing through `t.action_remove()`. Note: `shouldConfirmRemoveTask` already returns `false` for `completed` tasks, so this is a consistency cleanup with no change in confirmation behavior.

## Capabilities

### New Capabilities

None. No new durable capability is introduced.

### Modified Capabilities

None. All four fixes restore intended behavior, clean up resources, or eliminate log noise without changing any documented spec requirements. This change sets `skip_specs: true` in `.openspec.yaml`.

## Impact

- `src/background/task.ts`
- `src/background/site-handler.ts`
- `src/background/connection.ts`
- `src/panel/panel.ts`
- Unit tests under `tests/unit/` covering v1 migration coercion, timer cleanup, and `onstop`/`onerror` handling
- No dependency, manifest, or public API changes
