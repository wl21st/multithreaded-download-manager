# Design

## Context

`registerRemoteHandler` dispatches dynamic method names and `Task.initialization` consumes saved values as task records. `SimpleStorage.set` resolves on request success. Legacy migration currently prepares the native destination and deletes source data before `Task.update` starts writing the new browser record.

## Goals / Non-Goals

Validate extension commands and give recovery-critical state writes a committed outcome. Reuse the direct-storage host protocol checks and keep operation ordering and native publication recovery in the lifecycle change.

## Decisions

1. Use declared command tables at each runtime receiver with explicit allowed contexts, per-command argument validation, and structured errors. Preserve the asynchronous response shape for valid callers. Keep privileged destination and identity fields out of general task-edit payloads, and use the existing host command and schema checks at the native boundary.
2. Decode and migrate one stored record at a time. Use a record version and idempotent migrations, including the older numeric network options. Validate known storage backends and the conditional destination and state fields required by each backend. Preserve raw unreadable or unsupported records and expose a recovery diagnostic.
3. Own each write transaction explicitly. Attach transaction completion and abort handling before issuing writes, and await the transaction for app-visible success. Keep normal per-task updates ordered so an older pending write cannot replace a newer record.
4. For legacy migration, commit the validated destination pointer and task state before scheduling legacy payload deletion. If the browser commit fails, retain the original task and reconcile the prepared target on the next attempt. Treat post-commit cleanup as retryable and keep it idempotent.

## Risks / Trade-offs

- Older valid records may lack fields the current implementation assumes → add fixtures from pre-direct-storage and native-enabled versions.
- Disk state can temporarily lead browser state → test a transaction abort after request success and confirm the original staged data remains discoverable.
