# Design

## Context

Direct storage already serializes finalization within a live task and keeps periodic checkpoints. The helper publishes a file and removes the checkpoint sidecar before returning its final path. Firefox then updates its task record asynchronously. Legacy exports still use a download ID and a waiter keyed by that ID.

## Goals / Non-Goals

Bind each transition to the operation that started it and recover an interrupted publication. HTTP validation and browser record transaction semantics have their own changes.

## Decisions

1. Give start, pause, reset, remove, and save one operation owner per task. Capture an operation identity in asynchronous callbacks and guard state changes and cleanup against that identity. Wait for the corresponding checkpoint, cancel, or drain at destructive boundaries.
2. Use the task UUID to retain a durable native publication record. Record sufficient file evidence to reconcile interruptions before and after the filesystem operation, including when the helper response is lost. Verify the published file and confined path before returning the existing result. Make repeated finalization and acknowledgment idempotent. Retire the recovery record after the completed browser task record commits.
3. If a filesystem cannot prove whether the intended file was published, preserve recoverable evidence and report a recovery error. Recovering by a name alone could adopt an unrelated file after a collision.
4. Register or look up one legacy completion waiter per download ID, then query Firefox's current state. Resolve completion, cancellation, and errors through the same settlement path.

## Risks / Trade-offs

- Firefox can stop between native publication and browser commit → exercise helper termination, lost replies, and reload in controlled tests.
- Scheduled callbacks may arrive after destructive actions → test explicit callback order and pending writes without depending on sleeps.
