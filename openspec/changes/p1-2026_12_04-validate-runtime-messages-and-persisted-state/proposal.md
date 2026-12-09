# Proposal

## Why

The runtime dispatch layer trusts dynamically named methods and unchecked arguments, while stored task records are cast directly to interfaces. A migration checks `typeof data` rather than `typeof value`, and storage write promises currently acknowledge request success rather than transaction completion.

## What Changes

- Define an explicit message-method allowlist and runtime argument validation for task actions, task edits, settings, and native-helper messages.
- Add versioned, idempotent record migrations and validate numeric limits, URLs, destination identifiers, and storage backend identifiers before use.
- Reject malformed records individually with visible diagnostics while preserving their original data for recovery.
- Acknowledge persistent writes only after transaction completion and define explicit transaction ownership instead of sharing mutable ambient state.
- Await task metadata persistence and report failures where they affect recovery guarantees.
- Commit the destination record before cleaning up the original IndexedDB payload after migration.
- Out of scope: replacing IndexedDB task metadata with a server or automatically deleting incompatible records.

## Capabilities

### New Capabilities

- `runtime-command-contracts`: Validated command dispatch and controlled errors.
- `task-state-persistence`: Versioned records, durable acknowledgments, migrations, and recovery isolation.

### Modified Capabilities

None.

## Impact

Priority P2, with basic native protocol validation and disk checkpoints supplied by direct storage. Targets `src/util/webext/remote.ts`, `src/background/background.ts`, `src/util/storage.ts`, `src/background/task.ts`, common settings and task data, and the native migration commit boundary.

Static inspection confirms the v1 migration typo and shows legacy payload cleanup starting before the new task record is written. The storage wrapper currently acknowledges request success. Validate these failure windows with controlled aborts and restarts, and preserve existing valid messages and records.
