# Proposal

## Why

The webpage context menu uses the long label "Download with Multithreaded Download Manager" and offers only one action whose behavior depends on a setting. Users need a shorter entry and an explicit way to collect a link as a paused task without starting a transfer.

## What Changes

- Replace the existing webpage entry with a localized "Download Manager" submenu containing "Download now", "Add paused", "Download options...", a separator, and "Open manager".
- For a clicked HTTP(S) link, offer explicit immediate download, immediate paused-task creation, or the existing prefilled options dialog.
- Preserve the selected-links picker for selections; carry the chosen action into submission so "Add paused" cannot accidentally start the selected downloads.
- Keep the existing context-menu visibility toggle. Make the submenu's "Add paused" independent of the setting that hides the creation-dialog button.
- Retain the legacy direct-versus-options preference for compatibility, but explicit submenu actions determine behavior for this entry; explain this in Options.
- Out of scope: panel toolbar and task-row redesigns, new bulk controls, new download states, arbitrary selected-text URL parsing, and changes to download monitoring.

## Capabilities

### New Capabilities

- `webpage-download-menu`: Compact webpage context menu, explicit download actions, paused creation, selection handoff, and access to the manager.

### Modified Capabilities

None. The project currently has no durable capability specs.

## Impact

Targets `src/background/init.ts`, `src/dialog/create.ts`, `src/dialog/task-form.ts`, the shared form template as needed, context-menu option presentation in `src/options/options.pug`, and localized messages. Reuse existing task creation, the persisted `paused` state, and manager activation; no new permissions or dependencies are planned.

Coordinate with `make-download-task-lifecycle-reliable` and `validate-runtime-messages-and-persisted-state` where task creation and error handling overlap. Respect the future destination contract in `replace-browser-staging-with-direct-disk-storage`: this menu must not introduce a parallel storage path. The feature can use the current storage backend and does not depend on those changes being implemented first.
