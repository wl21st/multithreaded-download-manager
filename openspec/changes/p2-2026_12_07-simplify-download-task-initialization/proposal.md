# Proposal

## Why

`MultithreadedTask.init` in `src/background/multithreaded-task.ts` currently combines defaulting network settings, choosing and initializing storage, restoring saved chunk state, handling legacy-storage transition, and deciding whether to resume work. Static analysis flags this function as a complexity hotspot; extracting cohesive steps would improve reviewability without conflating the work with the separate in-progress task-lifecycle reliability change. Priority P2 reflects maintainability risk, not a confirmed runtime defect.

## What Changes

- Decompose task initialization into named, focused helpers or collaborators for storage setup, restored-data reconstruction, legacy transition handling, and start-intent selection, based on current ownership boundaries.
- Keep `MultithreadedTask` as the owner of task state transitions and preserve initialization order, queue ordering, persistence, and startup outcomes.
- Add or adapt focused tests around existing initialization branches before moving logic.
- Make no intended user-visible or persisted-data behavior changes. This is a pure refactor; no behavioral spec delta is appropriate (`skip_specs: true`).
- Keep the existing `make-download-task-lifecycle-reliable` change focused on lifecycle correctness; coordinate only where implementation edits overlap.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. This is an implementation-only refactor; `skip_specs: true` is set in `.openspec.yaml`.

## Impact

Primarily `src/background/multithreaded-task.ts` and its initialization/restoration unit and integration tests. The existing storage backends, task persistence schema, queue scheduler, and lifecycle contract remain unchanged.
