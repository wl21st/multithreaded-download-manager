# Design

## Context

See `proposal.md` for motivation and scope. Currently in `src/panel/panel.pug` and `src/panel/panel.ts`:
- Batch action buttons (`#start-selected`, `#pause-selected`, `#remove-selected`, `#search-filename`) live permanently in `#toolbar` as `.selection-tool` icon-only buttons, disabled whenever nothing is selected, duplicating per-row `.task-action` icons.
- `XTaskElement.applyFilter(keywords)` already handles WYSIWYG visibility, auto-deselection of hidden tasks, `selectionStart` cleanup, and `emptyFilteredTasks` state, but only evaluates keyword matching against `filename` and `url`.
- `browser.menus.onClicked` only calls `contextMenuTask.callAction(key, false)` on the single right-clicked task even when multiple tasks are selected.
- `DownloadState.isProgressing(state)` in `src/common/task-data.ts` already groups `'downloading' | 'saving' | 'queued'`.

## Goals / Non-Goals

**Goals:**
- Replace duplicate bare toolbar icons with a self-contained `#selection-bar` shown only when `>= 1` task is selected, with count, labeled actions, eligibility-aware disabled states, and clear-selection button.
- Reuse the exact same filtering pipeline (`matchesTaskFilter`) for both keyword and state filters so task creation, updates (`state`, `filename`, `url`), auto-deselection, `#select-all`, `Shift+Click`, `Ctrl/Cmd+A`, and bulk clear buttons share one source of truth.
- Keep context-menu target resolution pure and unit-testable.
- Stay responsive in narrow standalone panel windows and consistent in both light and dark themes.

**Non-Goals:**
- Adding extra batch actions (`Delete files`, `Reset`, `Copy links`) to `#selection-bar`.
- Persisting the selected state filter across panel reloads (matches the existing fresh-initial-state behavior of the keyword filter so tasks are never silently hidden on open).
- Changing background RPC APIs or task persistence format.

## Decisions

### 1. Contextual `#selection-bar` below `#toolbar` (Option B)
- **Choice**: Render `#selection-bar` as a sibling row adjacent to `#toolbar`, toggled via `[hidden]` whenever `selectedCount === 0` or `enableTaskSelection` is `false`.
- **Rationale**: Keeps `#toolbar` focused on list-level controls and prevents permanently disabled lookalike icons from cluttering narrow viewports. Text labels (or compact icon + label) remove ambiguity between single-row and batch actions.
- **Alternative considered**: Adding more `.selection-tool` icon buttons to `#toolbar` — rejected because it crowds narrow windows and duplicates per-row icons.

### 2. Pure eligibility & batch target helpers
- **Choice**: Add small pure helper functions (in a focused panel helper module or `src/panel/panel-selection.ts`) for:
  - Computing selection action eligibility (`canStart`, `canPause`, `canRemove`) from selected tasks' `state` and `canResume`.
  - Resolving context menu targets: return all selected tasks when `contextMenuTask` is selected and `selectedTasks.length > 1`, otherwise `[contextMenuTask]`.
- **Rationale**: Keeps `panel.ts` concise and allows direct `node:test` unit tests without a browser DOM.

### 3. Five-chip state filter (`all | active | paused | completed | failed`)
- **Choice**: Represent state filter as `TaskStateFilter = 'all' | 'active' | 'paused' | 'completed' | 'failed'`, where `'active'` delegates to `DownloadState.isProgressing(task.state)`.
- **Rationale**: Matches existing `DownloadState.isProgressing` semantics and fits cleanly on a narrow panel row without requiring separate chips for transient `saving` and `queued` states.
- **Alternative considered**: Separate chips for all 6 `DownloadState` values — rejected as noisier on narrow standalone windows.

### 4. Keyboard shortcut guards
- **Choice**: Handle `keydown` on `document`:
  - Ignore shortcuts when `#edit-task-modal` is open (`!editModalEl.hidden`) or when the active target is an editable element (`INPUT`, `TEXTAREA`, `SELECT`, or `isContentEditable`).
  - `Ctrl/Cmd+A`: when `enableTaskSelection` is true, select all visible tasks (`XTaskElement.selectAllVisible()`) and call `preventDefault()`.
  - `Escape`: when focus is not in `#task-filter-input` and `#task-filter-history` is hidden and at least one task is selected, clear selection.
- **Rationale**: Avoids interfering with typing in the filter input, closing the filter history dropdown, or editing task fields.

## Risks / Trade-offs

- **Risk**: Panel height jump when `#selection-bar` toggles visibility. → **Mitigation**: Keep `#selection-bar` compact (single slim row with flex-wrap fallback) anchored next to `#toolbar` inside the existing flex column layout so `#tasks-wrapper` smoothly adjusts.
- **Risk**: Context menu `visible` state in multi-selection could show an action applicable to some selected tasks but not the clicked task (or vice versa). → **Mitigation**: Compute context menu item visibility against the resolved target set (`targets.some(t => t.isActionShown(detail))`), and on click run the action only on eligible targets in that set.
- **Risk**: High-frequency `state` updates while filtered could thrash DOM layout. → **Mitigation**: Reuse `XTaskElement.applyFilterToTask(task)` which only mutates `task.hidden`, `visibleTaskCount`, and selection state when visibility actually flips.
