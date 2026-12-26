# Design

## Context

See proposal.md for motivation. `QueueLimitOptionsController` (`src/options/queue-limit-options.ts`) holds `globalLimit` and `hostRules` and writes the whole rule array through a `QueueLimitStorageBridge`. The options page (`src/options/options.ts`) renders rules from `getState()` and calls the controller from several handlers. Storage changes from another context are not observed by the controller.

## Goals / Non-Goals

**Goals:**
- Controller state always equals the last successfully saved configuration.
- Failures surface in the field the user edited.

**Non-Goals:**
- Live sync when another page changes the limits.
- Changing the stored format or the scheduler.

## Decisions

**Compute the next state, save it, then commit.** Each mutating method builds the next `globalLimit` or `hostRules`, awaits `bridge.save`, and assigns the fields only on success. On failure it rethrows a typed result so the page can report it. The current code assigns first and awaits second, which is the source of the divergence.
- Alternative: keep assigning first and roll back in `catch`. Rejected: concurrent edits could restore a stale snapshot over a newer successful save.

**Serialize saves in the controller.** Edits run through a single `CriticalSection`, so two quick edits cannot compute their next state from the same base and then race at storage. This uses the existing `CriticalSection` in `src/util/promise.ts`.
- Alternative: disable inputs while saving. Rejected: it does not stop a second handler from reading stale state.

**Return failures, don't throw, from public methods.** The page already handles `{ ok: false, ... }` for validation. A save failure is returned as `{ ok: false, reason: 'save-failed', field }`, which keeps the handler shape the same. `QueueLimitValidationReason` gains `save-failed`.

## Risks / Trade-offs

- [A save fails after the storage actually wrote the data] → Rare. The page shows a failure and the next load reads storage. Stored state is authoritative after reload, so the user sees the real value.
- [Serialized saves delay a second edit] → Saves are small local writes. The delay is not user-visible.

## Migration Plan

No data migration. Rollback restores the previous assign-first behavior.
