# Proposal

## Why

Legacy browser completion events can arrive before their waiter is registered. Direct storage adds a second boundary where the helper can publish a file before the extension records its completed path. Concurrent operations and late callbacks can leave task state inconsistent with either backend.

## What Changes

- Define legal state transitions and ownership of task operations, cancellation, and terminal outcomes.
- Reconcile current Firefox download state after registering completion listeners while the legacy browser-save path exists.
- Catch failures across persistence, checksum, finalization, and UI-triggered asynchronous methods, preserving actionable errors.
- Invalidate old operation generations so late callbacks cannot restart or recreate removed/reset tasks.
- Drain or cancel owned writes before destructive cleanup and settle queued/active resource ownership once.
- Reconcile an already-published native file after a lost reply or restart by task identity, without publishing a duplicate or restarting the download.
- Out of scope: a new state-machine library, unrelated UI redesign, and generic refactoring without a concrete lifecycle defect.

## Capabilities

### New Capabilities

- `download-task-lifecycle`: State transitions, operation generations, error propagation, cancellation, and completion reconciliation.

### Modified Capabilities

None.

## Impact

Priority P1, coordinated with direct storage. A mocked event-order probe demonstrated the missed completion in `src/background/browser-download.ts`. The native publication gap is visible in `native-host/lib/fs-ops.mjs` and `src/background/multithreaded-task.ts`: the helper removes its sidecar before returning the completed path to the extension.

Direct storage removes Firefox export for new downloads but does not remove cancellation and persistence races. Legacy-only fixes should remain proportionate to the storage rollout policy. Tests need controlled event order and rejected promises rather than timing-dependent sleeps.
