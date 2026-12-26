# Tasks

## 1. Reproduce the unbounded wait

- [x] 1.1 Add `tests/unit/native-host-timeout.test.ts` with a fake port that accepts `openTask` and never replies, and verify that the request is still pending after the quick-command bound on the current code (the test fails because the promise never settles). Verified: three cases failed before the fix, two by timing out and one by never settling.
- [x] 1.2 Add an integration case where a direct-storage task is paused while a `checkpoint` request is unanswered, and verify that the pause never completes on the current code. Verified: with the bounds set to effectively unbounded, both integration cases failed at the 2-second test timeout.

## 2. Bound native-host requests

- [x] 2.1 Add `HELPER_TIMEOUT` to `NativeHostErrorCode` and a per-command bound table with 30 seconds for quick commands, 10 minutes for `verifyChecksum` and `finalizeTask`, and no bound for `pickFolder`, then verify the task 1.1 request rejects with `HELPER_TIMEOUT` at the bound. Verified: the quick-command case rejects at the 50 ms test bound.
- [x] 2.2 On timeout, reject the timed-out request, tear down the connection through the existing disconnect path, and ignore any later reply for that `reqId`, then verify with a test that a reply after the timeout does not resolve another request. Verified: the teardown case fails the other pending request with `HELPER_DISCONNECTED`, and the stale-reply case keeps the next request pending.
- [x] 2.3 Make the bounds injectable so tests can use short values, then verify that `verifyChecksum` is not reported as a timeout before its 10-minute bound using a short test override. Verified: the client takes its bounds as a constructor option, and the long-bound case passes with a 300 ms override and a 100 ms reply.

## 3. Recovery and verification

- [x] 3.1 Verify the task 1.2 integration case: the abort completes after the bound. Verified. The task then ends as `failed` with the helper timeout as its error, not `paused`, because the pause path routes cleanup errors to `fail()`. This is recorded in design.md.
- [x] 3.2 Verify that a timed-out direct download resumes from its checkpoint on the next start, reusing only committed ranges. Verified at storage level: a resumed storage reuses only the first checkpointed range (1024 bytes) and not the uncheckpointed tail. The task-level resume on the next app start was not exercised.
- [x] 3.3 Run `npm run typecheck` and `npm test`, then verify the existing `direct-storage.test.ts`, `direct-task-lifecycle.test.ts`, and `native-host-client` tests still pass. Verified: typecheck passes, lint passes, and the full suite passes with 384 passing, 0 failing, and 2 tracked todo probes that belong to the queue and menu changes.

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied.
- Verify the archived result.
- Task-level resume after a helper timeout on the next app start is not covered by an automated test. Add one if the project requires task-level coverage.
