# Proposal

## Why

The current webpage context menu places all actions inside a "Download Manager" submenu, requiring an extra hover or click to start a direct download. Because Firefox automatically collapses multiple top-level items from the same extension into an extension-named submenu, adding a second top-level item alongside the existing submenu would still require two steps—so users need a setting to choose a single 1-click top-level item (defaulting to direct download) or the full submenu.

## What Changes

- Reintroduce a configurable selector on `addContextMenuToLinkType` in Settings and Options supporting four modes:
  - `downloadDirectly` (**default**): single top-level item that immediately downloads a clicked HTTP(S) link or opens the selected-links picker for selections.
  - `addPaused`: single top-level item that adds a clicked HTTP(S) link as a paused task immediately or opens the selected-links picker in paused mode.
  - `askForOptions`: single top-level item that opens the prefilled task creation options dialog for a clicked link or opens the selected-links picker for selections.
  - `submenu`: the existing "Download Manager" submenu containing "Download now", "Add paused", "Download options...", separator, and "Open manager".
- Label the single top-level item with a short `MDM` prefix (for example, `MDM: Download now`, `MDM: Add paused`, `MDM: Download options...`) instead of the full extension name.
- Register only the active mode's webpage menu item(s) at runtime so Firefox displays a true 1-click top-level item in top-level modes without auto-grouping, while keeping `addContextMenuToLink` as the visibility toggle.
- Update the Options interface row and description to expose the 4-mode selector alongside `addContextMenuToLink`, and update README documentation and unit/integration tests.
- Out of scope: changing `monitorDownloadType` behavior, redesigning panel or task-row context menus, or altering task persistence/network backends.

## Capabilities

### New Capabilities

- `webpage-download-menu`: Configurable webpage link and selection context menu supporting 1-click top-level modes (`MDM:` prefixed direct download, add paused, or options dialog) and the multi-action `Download Manager` submenu, defaulting to top-level direct download.

### Modified Capabilities

<!-- None in openspec/specs/; webpage-download-menu is not yet archived from add-webpage-download-submenu. -->

## Impact

Targets `src/common/settings.ts` (`addContextMenuToLinkType`), `src/background/webpage-menu.ts`, `src/background/init.ts`, `src/options/options.pug`, localized strings under `src/_locales/` (and generated i18n typings), `README.md`, and `tests/unit/webpage-menu.test.ts` (plus any Options/settings assertions). Supersedes the always-submenu presentation from `add-webpage-download-submenu` while reusing its `handleWebpageMenuAction`, `updateWebpageMenuForShown`, selection handoff, and paused-creation flow.
