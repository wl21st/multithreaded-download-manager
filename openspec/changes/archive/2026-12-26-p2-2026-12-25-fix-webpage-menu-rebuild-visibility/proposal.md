# Proposal

## Why

The webpage context menu can stop responding to its visibility toggle after the user changes the menu mode. `setupWebpageContextMenu` marks a rebuild as pending by assigning `pendingRebuild` after the rebuild's async function has already finished. When the browser does not provide `menus.remove`, the rebuild runs synchronously to completion, its `finally` clears the flag, and then the outer assignment sets the flag to a resolved promise that is never cleared. From then on the visibility listener skips every update. Production passes `browser.menus`, which has `remove`, so the bug is latent there, but the current spec already requires the toggle to work after a mode change.

## What Changes

- The pending-rebuild flag is cleared only after the rebuild promise settles, so it cannot end up stuck.
- Visibility changes after a mode switch reach the active menu structure in every browser configuration.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `webpage-download-menu`: the menu visibility requirement gains a scenario for toggling visibility immediately after a mode change, including without a menu removal API.

## Impact

- `src/background/webpage-menu.ts`: restructure the rebuild so the flag is set before any completion path can clear it.
- `tests/unit/webpage-menu.test.ts`: real test for the visibility-after-rebuild case; the todo probe in `tests/unit/shared-state-followups.test.ts` is removed.
- No change to menu ids, labels, or click handling.
