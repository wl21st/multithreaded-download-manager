# Design

## Context

See proposal.md. `Task.remove()` (`src/background/task.ts`) chains `markIncompleteRemovedAsFailed` onto `historySyncPromise`. Updates applied after removal chain after it. `MultithreadedTask.remove()` writes `paused` before the base removal, so that update is ordered before the mark. Only the completion path writes a terminal status after removal.

## Findings

- The completion path in `runFinalization` (`src/background/multithreaded-task.ts`) checks `removed` before `finalizeDirectFile`. It then awaits `commitUpdate({ state: 'completed' })`, which awaits `Task.storage.setCommitted` before `applyUpdate`. A removal during that await reaches `applyUpdate` after the removal mark, so the row moves from `failed` to `downloaded`.
- `finalizeDirectFile` publishes the file before that commit. `DirectFileChunkStorage.delete()` keeps a finalized file, so the published file remains after removal.
- Reproduction: a stalled `setCommitted` with a removal during the stall made the row `downloaded`. That run stubbed the commit without publishing a file, so it shows the ordering only, not the file state. It was removed from the repo because its `failed` expectation was the wrong one.
- Other late writers were checked. Guarded updates (`removed` checks around each await) cannot write status after removal, and the only unguarded status write is the `paused` update that runs before the mark.

## Decision needed

- Recommended: keep `downloaded` when the file was published (current behavior), and document it in the spec delta.
- Alternative: treat removal as final and skip the completion commit after removal. Rejected: the file is already on disk, so the history row would be `failed` for an existing file.

## Goals / Non-Goals

**Goals:**
- Make the spec match the file state after removal.
- Keep the history status truthful for a published file.

**Non-Goals:**
- Changing the completion path or the removal mark.
- Adding a history guard.

## Migration Plan

No migration. The change is documentation only until the decision is made.
