# Tasks

## 1. Reproduce the duplicate open

- [x] 1.1 Add `tests/integration/direct-storage-open-race.test.ts` with a stubbed native-host client that gates `validateDestination`, and verify that two concurrent `openForTransfer()` calls on a task with no destination currently issue two `openTask` requests with different `taskUuid`s (the test fails on the current code)
- [x] 1.2 Add a case where `load()` and `verifyHostChecksum()` run concurrently on a closed task with an existing destination, and verify that the test currently records two `openTask` requests

## 2. Serialize transfer-state changes

- [x] 2.1 Rename `checkpointSection` to `transferSection`, route `openForTransfer()` through it, and skip the native-host open when the transfer is already open, then verify the task 1.1 test passes with one `openTask` and one `taskUuid`
- [x] 2.2 Route the implicit opens in `load()` and `verifyHostChecksum()` through the same section, and queue `finalizeToDisk()` behind it without making it open, then verify the task 1.2 test passes with one `openTask`
- [x] 2.3 Serialize `abortTransfer()` and `reset()` through the same section so an abort requested while an open is pending runs after it, then verify with the test "aborts the host session when abortTransfer runs while an open is pending" that the transfer is closed and `abortTask` was called for the task's `taskUuid`

## 3. Regression coverage

- [x] 3.1 Run `npm run typecheck` and `npm test`, then verify the existing `direct-storage.test.ts` and `direct-task-lifecycle.test.ts` cases still pass. The full suite passes (375/375). One unit test in `tests/unit/monitor-and-locales.test.ts` (M1) relied on the native-helper failure landing after its manual `queued` state override. The open path now adds microtask hops, so the failure lands later; the test now lets the failure settle before the override. The dedupe logic is unchanged.

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied.
- Verify the archived result.
- Track the checksum-only session lifetime (a session opened by `verifyHostChecksum` stays open until resume, abort, or disconnect) as a separate change.
