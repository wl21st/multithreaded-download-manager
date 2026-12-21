# Proposal

## Why

The main downloads panel already supports task selection, `#select-all`, and toolbar keyword filtering, but its batch workflow still has three ergonomics gaps: batch actions live as permanently disabled bare icons in `#toolbar` that duplicate single-task row icons, right-clicking inside a multi-selection still acts only on the single clicked task, and there is no quick state filter (Active / Paused / Completed / Failed) alongside keyword search. Replacing the duplicate toolbar icons with a contextual selection bar, adding state filtering, making context menus selection-aware, and adding common keyboard shortcuts makes managing filtered downloads clearer and faster while keeping narrow windows uncluttered.

## What Changes

- **Contextual selection bar (`#selection-bar`)**: Replace the always-visible disabled `.selection-tool` icon buttons in `#toolbar` (`#start-selected`, `#pause-selected`, `#remove-selected`, `#search-filename`) with a contextual bar that appears only when one or more tasks are selected. The bar displays the selected count (`N selected`), labeled action buttons for the existing batch set (**Start**, **Pause/Stop**, **Remove**, **Search filename**), and a clear-selection (`x`) button. Each action button is enabled only when at least one selected task is eligible for that action. Existing confirmation rules (`skipConfirmRemoveTask`, `confirmPauseIsStop`) continue to apply.
- **Deferred extra batch actions**: Extra batch actions (`Delete files`, `Reset`, `Copy links`) are explicitly out of scope for this change because single-task row actions remain the default.
- **Selection-aware context menu**: When the user right-clicks a task that is already part of a multi-selection, invoking a task action from the context menu applies to all eligible selected tasks (respecting batch confirmations). Right-clicking an unselected task or single-task selection continues to act only on that task.
- **Selection keyboard shortcuts**: Add `Ctrl/Cmd+A` to select all visible tasks and `Escape` to clear the active selection (without interfering with typing or closing the filter history dropdown / clearing the filter input when the filter input is focused).
- **State filter chips alongside keyword filter**: Add a compact 5-chip state filter control (`All`, `Active`, `Paused`, `Completed`, `Failed`, where `Active` groups `downloading`, `saving`, and `queued` via `DownloadState.isProgressing`) that combines with the existing keyword filter using logical AND. Visibility, auto-deselection of hidden tasks, `#select-all`, `Shift+Click` range selection, `#clear-completed-tasks`, and `#clear-failed-tasks` all operate strictly on tasks matching both filters.

## Capabilities

### New Capabilities
- `download-panel-ui`: Contextual selection bar, selection-aware context menu, selection keyboard shortcuts, and state filter chips combined with keyword filtering in the main downloads panel. *(Note: extends the `download-panel-ui` capability introduced in the unarchived change `p2-2026-12-18-improve-download-panel-ui`.)*

### Modified Capabilities
<!-- None yet in openspec/specs/. -->

## Impact

- `src/panel/panel.pug`: Remove `.selection-tool` buttons from `#toolbar`, add `#selection-bar` and `#task-state-filter` chip bar.
- `src/panel/panel.ts`: Track active state filter alongside keyword filter, update selection bar visibility/count/action eligibility, add `Ctrl/Cmd+A` and `Escape` handling, and route context menu clicks to selected tasks when clicking inside a multi-selection.
- `src/panel/panel-filter.ts` / `src/panel/panel-filter-ui.ts`: Add pure state-matching helpers and state filter chip interaction.
- `src/panel/panel.styl` and `src/common/theme/dark.styl`: Style `#selection-bar` and `#task-state-filter` in light and dark themes, including narrow standalone window wrapping.
- `src/_locales/en/messages.cson` and `src/_locales/zh_CN/messages.cson`: Add labels for selection count, clear selection, and state filter chips.
- `tests/unit/panel-filter.test.ts` and new/updated panel unit tests for selection bar eligibility, state filtering, and context-menu target resolution.
