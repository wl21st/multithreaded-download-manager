# Proposal

## Why

`QueueLimitOptionsController` changes its in-memory global limit and host rules before `bridge.save` succeeds. When a save fails, the controller still holds the unsaved value. The next render shows the failed rule as if it were saved, and the next successful save writes the whole rule list, which persists the rule the user was told had failed. The options page also has no error path for a rejected save, so the failure is an unhandled rejection with no message.

## What Changes

- A limit edit SHALL be treated as applied only after the save succeeds. If the save fails, the controller keeps the previously saved limits and the page reports the failure.
- Host-rule edits SHALL NOT persist rules from an earlier failed edit.
- The options page SHALL show a save failure next to the field the user changed, instead of an unhandled rejection.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `download-task-queue`: adds a requirement that a failed limit save leaves the last saved configuration in effect and is reported to the user.

## Impact

- `src/options/queue-limit-options.ts`: commit in-memory state after a successful save; roll back on failure.
- `src/options/options.ts`: catch save failures in the global-limit, add, edit, and remove handlers and show them with the existing error helpers.
- Tests: `tests/unit/queue-limit-options.test.ts` gains failure cases.
- No change to the stored format or to the scheduler, which reads storage.
