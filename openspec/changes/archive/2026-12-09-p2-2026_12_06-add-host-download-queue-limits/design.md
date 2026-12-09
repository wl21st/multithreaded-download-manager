# Design

## Context

`MultithreadedTask` currently counts `downloading` tasks and pending direct starts against `simultaneousTasks`. Its timer takes a slice of queued task IDs based on global capacity. Starting a task can await the native helper before the first request, and entering `saving` currently wakes the queue. Initialization can invoke `start()` while `Task.initialization` is still restoring the list.

`MultithreadedTask` also replaces `data.url` with the effective response URL. The upstream duplicate-URL change introduces `submittedUrl` for the original URL. That field can supply a stable hostname independently of the URL used for transfers and retries.

## Goals / Non-Goals

Keep ordering and capacity decisions in a scheduler that can be tested without Firefox, and keep transfer, storage, and state changes in the background task. The scheduler governs whole download attempts. Connection acquisition and browser-owned transfers have their own boundaries.

## Decisions

1. **Use one scheduler for ordering and admission.** Extract a scheduler that owns an ordered pending queue, an active reservation per task attempt, and global and per-host usage. Every start request joins that queue, including manual Start, recovered starts, and retries that only need to save. Walk the queue in enqueue order. Stop when global capacity is exhausted and skip individual tasks whose host is full. Check both limits, remove the entry, and reserve both slots in the same synchronous step before dispatching the attempt. Count all active host reservations so a new rule can take effect immediately. Per-host queues would need a second ordering policy to choose which host gets a global slot. The existing fixed slice would overlook eligible tasks behind blocked hosts.

2. **Tie reservations to attempt ownership.** Carry the reservation through setup, transfer, and saving, with a token that only the owning attempt can release. Release on confirmed completion or on settlement after a stopped attempt. A wakeup after release runs the same queue pass. Connect pause, reset, remove, failure, and aborted startup to the corresponding cleanup path. Save-only retry and startup recovery acquire capacity before finalization. An explicitly requested legacy export can use a save-only start intent while retaining its existing data-preservation checks and completion result. A `saving` state change alone has no scheduling effect. Deriving ownership from visible states would leave gaps during native helper startup and cleanup.

3. **Use the submitted hostname and durable queue order.** Resolve the hostname with the same normalization for rules and submitted URLs. Use the URL parser's canonical hostname, including its case and internationalized-name handling. Treat a trailing DNS root dot as equivalent and group by hostname independently of scheme and port. Reuse `submittedUrl` when available, or initialize stable submitted-URL metadata before the first request. For older records, fall back to the stored transfer URL and retain that choice. A deliberate URL edit replaces the submitted identity for the next admission. A queued edit retains its enqueue position and wakes the scheduler. Matching `data.url` on every pass would move redirected tasks to another host bucket. Persist enqueue order alongside the start intent. Wait until restoration is complete before the first queue pass, and seed records without saved order deterministically by task ID. Keep deliberate pauses and existing legacy transition eligibility checks during recovery.

4. **Reuse the global settings key.** Keep `simultaneousTasks` as the global limit and add a persisted collection of exact-host overrides alongside it in Options. Parse each setting at the background boundary and present invalid values in Options. Reject repeated normalized hostnames and limits outside the positive safe-integer range. Recheck the queue after a valid settings update with a consistent settings snapshot. Retain the previous valid values if an update is invalid. A second global setting would create two competing sources of capacity.

## Risks / Trade-offs

- Slow disk finalization or a pending legacy save dialog can hold capacity. Keep the task visible as `Saving` until it settles so the user can see what occupies the slot.
- Startup cancellation, helper failure, and late callbacks can otherwise leak or double-release capacity. Keep reservation transitions idempotent and verify them with controlled startup and teardown races.
- Older redirected tasks may retain only their final URL. Use that recorded URL as the hostname source for those tasks.
- Task creation and duplicate admission overlap at startup. Keep admission to the scheduler after task registration and the existing duplicate check, and preserve the upstream duplicate-result and import behavior.

## Migration Plan

Keep valid saved `simultaneousTasks` values and interpret missing, blank, or invalid stored values as 10 on startup. Start with an empty set of host overrides when no valid saved rules exist. Derive submitted identity and queue order for older task records as they load. Keep existing task and file metadata readable by an older checkout. On downgrade, its original scheduler interprets the existing global settings key and ignores the host overrides and queue order metadata.
