# Tasks

## 1. Limits and hostname settings

- [x] 1.1 Reuse `simultaneousTasks` with a default of 10 and add exact-host overrides. Verify upgrade from a valid saved number and a blank value, rejection of invalid limits and duplicate rules, and matching of case, trailing-dot, internationalized, port, and subdomain variants.
- [x] 1.2 Add Options controls for the global maximum and hostname overrides. Document the default, fallback, and `Saving` behavior in the existing README settings documentation. Verify add, edit, remove, reload, and inline invalid-input feedback.

## 2. Queue scheduler

- [x] 2.1 Extract the scheduler with ordered task intents, host and global capacity checks, and synchronous reservation before dispatch. Unit test default 10 across hosts, configured and inherited limits, a host override above the global limit, FIFO selection, and skipping a saturated host.
- [x] 2.2 Add attempt-owned release and atomic settings updates. Unit test competing starts for the final slot, duplicate or stale releases, removal of queued intents, adding or raising limits, and lowering limits while current usage is above capacity.

## 3. Download lifecycle and restoration

- [x] 3.1 Route accepted new tasks, manual Start and Resume, and task retries through the background scheduler. Preserve task creation, duplicate results, and import behavior. Verify that a queued webpage-menu download starts no request or destination setup and that a competing Start cannot use the same slot.
- [x] 3.2 Hold both slots through `Saving` and release them after completion or stopped-attempt cleanup. Cover direct storage, save-only recovery, and explicitly requested legacy export. Test a held save under both limits and capacity release after pause, active removal, reset, and startup or save failure. Verify a late callback cannot release a later attempt's capacity.
- [x] 3.3 Use the submitted URL's normalized hostname and persist queue order. Restore tasks only after loading saved metadata and settings. Verify that redirects and restarts preserve host assignment, queued URL edits recheck capacity, old records have deterministic fallback order, and deliberately paused tasks stay paused.
- [x] 3.4 Connect valid settings updates to queue draining. Verify a waiting task starts after a limit is raised or a host override is removed, and that a live reduction permits existing work to finish before admitting another task against that limit.

## 4. End-to-end verification

- [x] 4.1 Run `npm run check`. Verify in Firefox with a configured host limit of two and a separate global cap that the third same-host task waits with zero task-owned requests, another host starts when both of its limits permit it, and completing a held save starts exactly one eligible task when one slot is available.
