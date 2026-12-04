# Proposal

## Why

`maxThreads` is per task and `simultaneousTasks` is global task admission; neither caps the combined requests to a service. Ten tasks with four connections each can attempt forty requests to the same matching URL group, making aggregate limits a critical missing capability.

## What Changes

- Add configurable URL match rules with a positive integer connection budget shared across all matching downloads.
- Acquire capacity before issuing initial, range, retry, and redirected download requests; hold it until the corresponding request ends.
- Apply all matching rules atomically, use fair waiting queues, support cancellation, and keep waiting time separate from network timeouts.
- Match the original task URL and effective request URL, retaining original-rule constraints through redirects and adding destination constraints before contacting that destination.
- Preserve per-task thread limits and simultaneous-task settings as additional independent constraints.
- Apply configuration changes to pending admissions immediately; reduced limits drain existing requests without starting more until usage permits.
- Out of scope: bandwidth throttling, increasing connection defaults, and moving HTTP networking into a helper.

## Capabilities

### New Capabilities

- `connection-budgets`: URL matching, shared admission, fair queues, release, and observable waiting state.

### Modified Capabilities

None. The initialized project has no existing capability specs.

## Impact

Priority P1 after the direct-storage work. Current evidence: `src/background/multithreaded-task.ts:134` counts tasks and `:441` derives quota from only one task's connections; `src/background/connection.ts` starts fetch in its constructor. Settings and options have no URL budget rules.

The redirect interception strategy requires a browser-backed feasibility check; silently enforcing only the original URL would fail the proposed contract. Integrate with the storage change's backpressure and the lifecycle change's cancellation ownership. Scheduler tests must measure request admissions across several tasks rather than only inspect per-task settings.
