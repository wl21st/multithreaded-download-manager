# Proposal

## Why

Completion events can arrive before their waiter is registered, while final persistence runs outside `saveFile()`'s catch block. Multiple operations launch asynchronous work without owning its outcome, risking stuck states, missed errors, and stale callbacks after removal.

## What Changes

- Define legal state transitions and ownership of task operations, cancellation, and terminal outcomes.
- Reconcile current Firefox download state after registering completion listeners while the legacy browser-save path exists.
- Catch failures across persistence, checksum, finalization, and UI-triggered asynchronous methods, preserving actionable errors.
- Invalidate old operation generations so late callbacks cannot restart or recreate removed/reset tasks.
- Drain or cancel owned writes before destructive cleanup and settle queued/active resource ownership once.
- Out of scope: a new state-machine library, unrelated UI redesign, and generic refactoring without a concrete lifecycle defect.

## Capabilities

### New Capabilities

- `download-task-lifecycle`: State transitions, operation generations, error propagation, cancellation, and completion reconciliation.

### Modified Capabilities

None. The initialized project has no existing capability specs.

## Impact

Priority P1, coordinated with direct storage. A mocked event-order probe demonstrated the missed completion in `src/background/browser-download.ts`; live Firefox timing has not been reproduced. Static evidence includes `src/background/multithreaded-task.ts:498-543`, `:568-649`, `src/background/task.ts:109-135`, and `src/background/background.ts:27`.

Direct storage removes Firefox export for new downloads but does not remove cancellation and persistence races. Legacy-only fixes should remain proportionate to the storage rollout policy. Tests need controlled event order and rejected promises rather than timing-dependent sleeps.
