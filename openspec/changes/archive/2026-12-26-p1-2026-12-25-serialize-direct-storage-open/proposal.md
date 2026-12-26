# Proposal

## Why

`DirectFileChunkStorage.openForTransfer()` checks shared state (`destination`, `isOpen`) before awaiting destination validation and the native-host `openTask` call, and nothing serializes concurrent callers. `load()`, `verifyHostChecksum()`, and `finalizeToDisk()` each open the transfer when `isOpen` is false, so overlapping callers can run the open path twice. When a task has no destination yet, each caller generates its own random `taskUuid`; the last one to finish overwrites `destination`, leaving the earlier native-host session open on a task identity the storage no longer tracks. Writes, checkpoints, and finalization can then target the wrong partial file or leave an orphaned session.

## What Changes

- Concurrent callers that need an open direct-storage transfer SHALL share a single in-flight open and one destination identity, instead of each performing their own open.
- An open that is already in progress or completed SHALL NOT trigger a second `openTask` for the same task.
- No change to on-disk layout, native-host protocol, or user-visible settings.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `direct-file-storage`: adds a requirement that concurrent transfer-open requests for one task resolve to a single destination identity and a single native-host open.

## Impact

- `src/background/direct-chunk-storage.ts`: `openForTransfer()`, and its callers `load()`, `verifyHostChecksum()`, `finalizeToDisk()`.
- `src/background/destination.ts`: destination snapshot creation is reached only through the serialized open path.
- Tests: new integration test `tests/integration/direct-storage-open-race.test.ts` reproducing the duplicate open and the split `taskUuid`.
- No API, dependency, or persisted-format changes.
