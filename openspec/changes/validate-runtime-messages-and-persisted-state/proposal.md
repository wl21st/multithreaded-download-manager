# Proposal

## Why

The runtime dispatch layer trusts dynamically named methods and unchecked arguments, while stored task records are cast directly to interfaces. A migration checks `typeof data` rather than `typeof value`, and storage write promises currently acknowledge request success rather than transaction completion.

## What Changes

- Define an explicit message-method allowlist and runtime argument validation for task actions, task edits, settings, and native-helper messages.
- Add versioned, idempotent record migrations and validate numeric limits, URLs, destination identifiers, and storage backend identifiers before use.
- Reject malformed records individually with visible diagnostics while preserving their original data for recovery.
- Acknowledge persistent writes only after transaction completion and define explicit transaction ownership instead of sharing mutable ambient state.
- Await task metadata persistence and report failures where they affect recovery guarantees.
- Out of scope: replacing IndexedDB task metadata with a server or automatically deleting incompatible records.

## Capabilities

### New Capabilities

- `runtime-command-contracts`: Validated command dispatch and controlled errors.
- `task-state-persistence`: Versioned records, durable acknowledgments, migrations, and recovery isolation.

### Modified Capabilities

None. The initialized project has no existing capability specs.

## Impact

Priority P2, with the minimum native protocol checks and durable resume contract included in P0. Targets `src/util/webext/remote.ts`, `src/background/background.ts`, `src/util/storage.ts`, `src/background/task.ts:25-54`, common settings/task data, and the proposed helper boundary.

The migration typo is statically confirmed. Request-success versus commit behavior is an observed API-wrapper contract deficiency, not a reproduced instance of lost user data. Preserve current valid messages and records with explicit migrations rather than relying on TypeScript assertions.
