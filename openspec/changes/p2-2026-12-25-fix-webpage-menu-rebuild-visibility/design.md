# Design

## Context

See proposal.md. In `src/background/webpage-menu.ts`, `listenMenuType` starts an async rebuild loop that removes old items when `menus.remove` exists and re-registers. The original code set `pendingRebuild` to the rebuild promise and cleared it in the loop's `finally`. A rebuild that never awaits (no `menus.remove`) runs its `finally` before the assignment, so `pendingRebuild` is set to a promise that never clears it. Every later mode change and visibility update is then skipped.

## Goals / Non-Goals

**Goals:**
- The rebuild guard is set before the rebuild starts and cleared when the rebuild's loop ends, with no window where the guard is wrong.
- Visibility and mode changes stay ordered without new state.

**Non-Goals:**
- Changing rebuild semantics or the desired-type loop.
- Changing how menu items are created.

## Decisions

**Guard the rebuild with a synchronous flag cleared inside the loop.** `rebuilding` is set to `true` before the rebuild starts and set back to `false` in the loop's `finally`. The `finally` runs in the same synchronous step as the loop's last check, so no mode change can fall between the loop ending and the guard clearing.
- Alternative considered: `pendingRebuild = rebuild().finally(() => { pendingRebuild = null })`. Rejected after the regression tests showed it still drops a mode change made in the same tick as a synchronous rebuild. The `finally` callback runs a microtask later, so the guard is still set when the change arrives.
- Alternative considered: await a microtask before rebuilding. Rejected: it hides the ordering problem rather than removing it.

**Gate visibility updates only on a registered root.** `activeRootId` is cleared before a rebuild awaits `menus.remove`, so visibility updates are already skipped during removal. Once a root is registered it reads the current `visible` value, so an update there is correct and idempotent. The previous `pendingRebuild === null` check skipped updates in the window right after a synchronous rebuild, which left the new root with the old visibility, so it was removed.

## Risks / Trade-offs

- [A mode change arrives while the loop is awaiting removal] → The loop re-reads `desiredType` on each pass, so the newer mode is applied on the next pass. The regression test covers this case.
- [Visibility update lands on a root that a later pass replaces] → The replacement reads `visible` when it registers, so the final structure is correct.

## Migration Plan

No migration. Rollback restores the previous `pendingRebuild` guard.
