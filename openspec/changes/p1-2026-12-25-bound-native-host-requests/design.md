# Design

## Context

See proposal.md for motivation. `NativeHostClient.request` (`src/background/native-host-client.ts`) registers a pending entry per `reqId` and resolves it only when the helper replies or the port disconnects. The helper (`native-host/host.mjs`) closes every open session when its stdin ends, so a torn-down connection is a clean failure: the helper's sessions are aborted and the on-disk checkpoint remains the source of truth for resume.

## Goals / Non-Goals

**Goals:**
- No pending native-host request waits forever.
- A stalled helper unblocks pause, remove, and reset within the bound.
- Recovery uses the existing resume path rather than new state.

**Non-Goals:**
- Retrying requests. A retry could double-open a session or double-write a range.
- Making `pickFolder` time out. It waits for a human.
- Changing the protocol or the helper.

## Decisions

**Per-command bounds.** Quick commands (`openTask`, `writeChunk`, `checkpoint`, `abortTask`, `cleanupTask`, `validateDestination`, `resolveSystemDownloads`, `ping`, `openFile`, `revealFile`, `deleteFile`) use 30 seconds. `verifyChecksum` and `finalizeTask` use 10 minutes because they read or hash the whole payload. `pickFolder` has no bound.
- Alternative: one bound for all commands. Rejected: a 30-second limit would fail healthy checksums of large files.

**Tear down the connection on timeout.** The timed-out request rejects with `HELPER_TIMEOUT`, then the client runs the same teardown as a disconnect: other pending requests reject with `HELPER_DISCONNECTED`, and the helper aborts its sessions when its stdin closes.
- Alternative: reject only the timed-out request. Rejected: a helper that did not answer one request may have a session half-open. The next `openTask` would abort it anyway, but the storage would not know that.
- Alternative: retry. Rejected: `openTask` could create a second session and `writeChunk` could repeat a write whose outcome is unknown.

**Resume after a timeout uses the checkpoint.** Only checkpointed ranges are reused, so bytes written after the last checkpoint are downloaded again. This matches the existing disconnect behavior in `direct-file-storage`.

**A timeout during pause reports a failure.** `MultithreadedTask.pause()` already routes any error from its cleanup (`persist` then `abortTransfer`) to `fail()`, so a timed-out checkpoint ends the task as `failed` with the helper timeout as its error, not as `paused`. The checkpoint still resumes the download. Changing pause to swallow errors would alter behavior for every error type and is a separate decision.

**Late replies are ignored by identity.** The pending entry is deleted at timeout, so a late reply with the same `reqId` finds nothing to resolve.

## Risks / Trade-offs

- [A slow but healthy disk exceeds 30 seconds on `writeChunk` or `checkpoint`] → The write frame is capped at 512 KiB, so this needs a severely stalled disk. The task fails recoverably and resumes from its checkpoint. The bound is a single constant to tune.
- [A stall in `verifyChecksum` or `finalizeTask` holds a task for up to 10 minutes] → Acceptable for a rare stall. Pause during finalization waits for the same bound.
- [Teardown forces every active task on the helper to resume] → Only happens after a stall, when the helper is already unresponsive. Tasks resume from checkpoints.

## Migration Plan

No data migration. The change is internal to the background client. Rollback restores unbounded waits.
