# Design

## Context

See proposal.md for motivation. `DirectFileChunkStorage` tracks one native-host transfer per task with `destination`, `isOpen`, and `disconnectSub`. `openForTransfer()` reads and writes these fields across awaits (`resolveGlobalDestination` or `validateExistingTaskDestination`, then `client.openTask`). `persist()` and `finalizeToDisk()` already serialize on `checkpointSection`, but the open, abort, and reset paths do not.

Investigation of the production call sites found:

- `MultithreadedTask.runTransferAttempt` calls `openForTransfer` inside the task's `flushBeforeRemove` lock, and `pause`/`reset`/`remove` call `abortTransfer` inside the same lock. Those flows are already ordered at the task level.
- `MultithreadedTask.getChecksum` on the direct path calls `verifyHostChecksum`, which opens the transfer when `isOpen` is false. It does not take `flushBeforeRemove`. `filename-search.ts` reaches it from a user-initiated search, so it can overlap a resume-open for the same task. The two opens then both call `openTask` with the same `taskUuid`.
- A destinationless open is only reachable through overlapping `openForTransfer` calls. The task-level lock prevents that today, so the split-identity case is a storage-level invariant rather than a current user-visible failure. The reproduction test confirms the storage layer issues two `openTask` calls with different `taskUuid`s when two callers overlap.
- `finalizeToDisk` never calls `openTask`. The native host's `finalizeTask` reopens the session itself when none exists (`native-host/lib/fs-ops.mjs`, lines 585–597). Finalization therefore only needs to be ordered behind an in-flight open.
- The native host's `openTask` aborts any existing session for the same `taskUuid` before reopening it (`fs-ops.mjs`, lines 249–252). A duplicate open therefore churns the host session and can leave the client's committed-range and checkpoint accounting out of step with the host.

## Goals / Non-Goals

**Goals:**
- At most one `openTask` per task while a transfer is open, and one destination identity per task.
- Every operation that changes transfer state (open, checkpoint, finalize, abort, reset) is ordered against the others in one place.

**Non-Goals:**
- Changing `NativeHostClient` or the native-host protocol.
- Changing task-level lock usage in `multithreaded-task.ts`.
- Serializing `writeFrame`; it keeps its credit-based flow control.
- Closing a session that was opened only for checksum verification. This is pre-existing behavior and is surfaced for follow-up rather than absorbed into this change.

## Decisions

**One serialization section for all transfer-state operations.** Rename `checkpointSection` to `transferSection` and use it for `openForTransfer`, the implicit opens in `load()` and `verifyHostChecksum()`, `persist()`, `finalizeToDisk()`, `abortTransfer()`, and `reset()`. Inside the section, re-check `isOpen` before calling `openTask`, so a second caller reuses the first caller's transfer and destination.
- Alternative: a dedicated open-only section. Rejected: an abort or reset could still interleave with an open, which is the bug in task 2.3.
- Alternative: memoize one in-flight open promise. Rejected: failure and reset handling would need extra state that the section already provides.

**Abort and reset are queued behind pending opens, so no generation counter is needed.** If `abortTransfer()` is called while an open is pending, it waits for the open and then aborts the host session. This replaces the generation-check idea from the first draft, which is unnecessary once abort and reset are serialized.

**`finalizeToDisk` stays non-opening.** It keeps its existing validation step and uses the shared section only to order itself behind in-flight opens. The host reopens the session if it needs to.

## Risks / Trade-offs

- [Abort and reset wait for an in-flight open or checkpoint] → Pause latency is unbounded if the native host never answers, because `NativeHostClient.request` has no timeout. Pause already waits on checkpoints for the same reason; this change extends the wait to pending opens (for example, from `verifyHostChecksum`). Mitigation: request timeouts in `NativeHostClient`, tracked as a follow-up.
- [A `persist()` now waits behind an open] → This is the intended ordering: a checkpoint must not run against a session that is still opening.
- [Checksum-only opens leave a host session open until resume, abort, or disconnect] → Pre-existing and out of scope; tracked for follow-up.

## Migration Plan

No data migration. The change is internal to the background worker. Rollback is reverting the commit, which restores the previous unserialized behavior.
