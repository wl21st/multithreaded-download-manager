# Design

## Context

See `proposal.md` for motivation and scope. All four items are localized, single-file fixes inside existing modules with no cross-module contract changes.

## Goals / Non-Goals

**Goals:**
- Ensure legacy v1 string-typed network parameters are properly converted to numbers on startup.
- Guarantee the 10 s abort timer created by `SiteHandlerInvoker.invoke` is cleared as soon as the handler settles.
- Prevent unhandled rejections from `Connection.onStopped` and eliminate false-positive warnings on normal `StreamFilter.onstop` completion.
- Keep `#clear-completed-tasks` aligned with `#clear-failed-tasks` in calling `backgroundRemote.callTaskMethod(t.taskId, 'remove')` directly.

**Non-Goals:**
- Changing confirmation policy for removing completed or unfinished tasks (`panel-confirmations.ts` already skips confirmation for `completed`).
- Refactoring `SiteHandlerInvoker` or `Connection` architecture beyond these targeted fixes.
- Modifying `eslint-suppressions.json` outside lines directly touched by these fixes.

## Decisions

1. **v1 network-option check (`src/background/task.ts:84-87`)**
   - Change `if (typeof data === 'string' && value !== '')` to `if (typeof value === 'string' && value !== '')` and guard with `Number.isFinite`? Keep minimal: `Number(value)` matches the original intent; only fix the variable name (`data` → `value`).
   - *Alternative considered*: Removing the v1 migration block entirely. Rejected because preserving v1 load compatibility is safer and costs one token.

2. **`SiteHandlerInvoker` timer cleanup (`src/background/site-handler.ts:38-41`)**
   - Capture `const timer = setTimeout(() => controller.abort(), 10000)` and return `handler(url, controller.signal).finally(() => clearTimeout(timer))` (or clear in a `try/finally` inside an async wrapper if `handler` could throw synchronously—using `Promise.resolve().then(...)` or `try { return await ... } finally { clearTimeout(timer) }` ensures synchronous throws also clear the timer).
   - Also clear the previous timer? `abortLast()` aborts `this.lastController`, which rejects/resolves the previous handler and triggers its `finally`.

3. **`Connection` `onStopped` and `StreamFilter.onstop` (`src/background/connection.ts:241, 359-361`)**
   - Attach `.catch(error => console.error(error))` to `connection.onStopped(details)` (matching the existing `console.error` pattern in `StreamsConnection.abort`).
   - Split `filter.onstop` and `filter.onerror`:
     - `filter.onstop` finishes cleanly (`this.done = true; this.filter = undefined; this.onDataAvailable?.(); try { filter.close() } catch { }`) without logging a warning.
     - `filter.onerror` logs `console.warn(e)` and runs the same teardown.

4. **`#clear-completed-tasks` (`src/panel/panel.ts:714-716`)**
   - Call `void backgroundRemote.callTaskMethod(t.taskId, 'remove')` directly for `XTaskElement.getVisible().filter(t => t.data.state === 'completed')`, matching `#clear-failed-tasks`.

## Risks / Trade-offs

- **Risk**: `filter.onstop` firing with an error state on some Firefox versions → **Mitigation**: Only suppress the warning on `onstop` when `e` is not an error (or keep `console.warn(e)` if `e?.error` is present); `onerror` always warns.
- **Risk**: `handler()` throwing synchronously before returning a Promise → **Mitigation**: Wrap the call in `try { return await handler(url, controller.signal) } finally { clearTimeout(timer) }`, or clear `timer` in a synchronous `catch` block before rethrowing.
