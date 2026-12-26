# Proposal

## Why

`NativeHostClient.request` has no timeout. If the native helper accepts a request and never replies, the returned promise never settles. Since the direct-storage open/abort fix, pause, remove, and reset wait for in-flight host operations, so one stalled `openTask`, `checkpoint`, or `verifyChecksum` can freeze a task's pause or removal indefinitely. The existing `direct-file-storage` capability says disconnection must produce an actionable error, but a silent helper produces no error at all.

## What Changes

- Every native-host request except the interactive `pickFolder` command SHALL have a bound. When the bound expires, the request fails with a new `HELPER_TIMEOUT` error and the helper connection is torn down, so the helper closes its open sessions.
- Quick commands use a 30-second bound. `verifyChecksum` and `finalizeTask` read or hash whole payloads and use a 10-minute bound.
- A reply that arrives after its request has timed out is ignored.
- **BREAKING** for diagnostics only: a silent helper now surfaces as `HELPER_TIMEOUT` instead of hanging.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `direct-file-storage`: adds a requirement that native-host requests are bounded and that a timeout fails affected transfers recoverably.

## Impact

- `src/background/native-host-client.ts`: request timeouts, `HELPER_TIMEOUT` in `NativeHostErrorCode`, teardown on timeout.
- `src/background/direct-chunk-storage.ts` and `src/background/multithreaded-task.ts`: surface the new error through the existing failure path; no new state.
- Tests: new unit tests for the client and an integration test where the helper never answers.
- No change to the native-host protocol or on-disk format.
