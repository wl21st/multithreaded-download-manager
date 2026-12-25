# Design

## Context

The main downloads panel (`src/panel/panel.pug`, `src/panel/panel.ts`, `src/panel/panel.styl`, `src/common/theme/dark.styl`) renders live `x-task` custom elements synced from the background script via `TaskSyncRemote`. Currently:
- File deletion (`action_deleteFile`) and unfinished task removal (`action_remove`, `#remove-selected`, `#clear-failed-tasks`) unconditionally call `window.confirm(...)`.
- Settings in `src/common/settings.ts` are declaratively bound to `data-key` inputs in `src/options/options.pug`, and read in `src/panel/panel.ts` via `remoteSettings`.
- The panel has no task-filtering input; `#toolbar` is a wrapping flex row at the bottom of the panel containing 10–11 icon buttons (`28px` each).
- Standalone window mode (`iconClickAction = 'window'`) already exists in `src/background/init.ts` and `src/background/open-window.ts`, using `browser.windows.create({ type: 'popup' })`, `localStorage` bounds tracking in `src/common/base.ts`, and `TaskSyncRemote.prototype.activateWindow` in `src/panel/panel.ts`, but defaults to `500x350`, only restores extents when `windowSize`/`windowPosition === 'remember'`, does not un-minimize on activate, and inherits `#panel-size-request { width: 450px }`.

## Goals / Non-Goals

**Goals:**
- Provide independent, default-off confirmation skip settings for deleting downloaded files and removing unfinished download entries, live-synced to already-open panel views.
- Add a fast, unobtrusive inline keyword filter inside `#toolbar` with multi-keyword case-insensitive AND matching, WYSIWYG visible-only selection/bulk-clear semantics, and a custom upward-opening history dropdown persisted in `browser.storage.local`.
- Elevate the existing standalone panel window to the default `iconClickAction` (`'window'`) with polished default dimensions (`640x480`), persisted panel window bounds, minimized-window restore on activation, and responsive narrow-width behavior.
- Keep core filtering, history management, confirmation-gate logic, and window-activation/sizing helpers modular and unit-tested under `node:test`.

**Non-Goals:**
- Changing filtering in the Create Download dialog (`src/dialog/create.pug` / `url-provider.ts`) or the Download History page (`src/history/history.pug`).
- Disabling confirmations for non-resumable stop (`confirmPauseIsStop`), task reset (`confirmReset`), legacy restart (`confirmRestartLegacyDirect`), or Download History deletions.
- Removing toolbar popup, tab, or sidebar modes from `iconClickAction` in Options.

## Decisions

### 1. Two Independent Confirmation Settings with Live Sync
- Add `skipConfirmDeleteFile = false` and `skipConfirmRemoveTask = false` to `Settings` in `src/common/settings.ts` and bind them as checkboxes under the **Interface** tab in `src/options/options.pug`.
- Load both values during panel initialization in `src/panel/panel.ts` and subscribe to `browser.storage.onChanged` for those keys so toggling them in Options immediately updates already-open panel windows/tabs/sidebars.
- **Alternative considered**: A single combined checkbox. Rejected because deleting files from disk is irreversible data loss whereas removing unfinished/failed entries from the task list is low-risk; separate toggles let users choose their preferred safety level.

### 2. Pure Helper Module for Keyword Matching & Filter History
- Introduce a pure TypeScript module (e.g., `src/panel/panel-filter.ts`) encapsulating:
  - `parseFilterKeywords(query: string): string[]` (trim + split on whitespace, lowercased).
  - `matchesTaskKeywords(task: { filename?: string; url?: string }, keywords: readonly string[]): boolean` (empty keywords match all; otherwise every keyword must appear in `(filename || '')` or `(url || '')`, case-insensitively).
  - `recordFilterHistory(history: readonly string[], query: string, maxItems = 20): string[]` (trim, ignore empty, case-insensitive deduplication moving the latest query to index 0, slice to `maxItems`).
  - `removeFilterHistoryEntry(history: readonly string[], query: string): string[]` and `filterHistorySuggestions(history: readonly string[], input: string): string[]`.
- Persist history under a dedicated `browser.storage.local` key (`panelFilterHistory`) rather than adding it to `Settings` (keeping Options schema clean while sharing history across popup, window, tab, and sidebar and syncing updates via `browser.storage.onChanged`).
- **Alternative considered**: `localStorage`. Rejected because `browser.storage.local` provides cross-view change notifications (`onChanged`) and aligns with MV3 readiness.

### 3. Inline Toolbar Filter & Custom Upward-Opening History Dropdown
- Place `#task-filter` inside `#toolbar` with `flex: 1 1 130px; min-width: 110px; position: relative` so it shares the toolbar row on `>=450px` panels and wraps cleanly onto a second row on narrower sidebars.
- Render `#task-filter-history` as a positioned popover (`position: absolute; bottom: calc(100% + 2px); left: 0; right: 0; max-height: 200px; overflow-y: auto`) opening upward into `#tasks-wrapper`.
- Commit history entries only on explicit intent: `Enter`, input `blur` (ignoring clicks on dropdown/clear controls via `mousedown` `preventDefault()` or target checks), or when invoking a task/toolbar action while a non-empty filter is active.
- Keyboard flow:
  - `ArrowDown` / `ArrowUp` open/navigate the history list; `Enter` applies the highlighted history item (or commits the typed query if none is highlighted).
  - `Escape` closes the dropdown if open (and stops propagation so it does not trigger outer handlers); a second `Escape` clears the filter input.
- Add `#empty-filtered-tasks` alongside `#empty-tasks` in `#tasks-wrapper`, toggled explicitly in JS based on total tasks vs visible tasks (`#tasks:empty` remains accurate for zero total tasks; filtered-empty state activates when `total > 0 && visible === 0`).
- **Alternative considered**: Native `<datalist>`. Rejected because `#toolbar` sits at the bottom of the viewport and native `<datalist>` rendering/theming/item-deletion is unreliable in Firefox extension popups.

### 4. WYSIWYG Selection and Bulk Actions Under Active Filtering
- Represent filtered-out tasks using the `hidden` attribute (or `.filtered-out` class with `display: none`) on `XTaskElement`.
- Add `XTaskElement.getVisible()` and update:
  - Filter application: when a task becomes hidden, remove its `.selected` class (and clear `selectionStart` if hidden), then call `updateSelectionToolButtons()`.
  - `XTaskElement.toggleSelectAll()` and `Shift+Click` range selection: operate over `getVisible()` instead of `getAll()`.
  - `#clear-completed-tasks` and `#clear-failed-tasks`: operate over `getVisible()` so hidden tasks are never silently cleared.
  - `TaskSyncRemote.create()` and `TaskSyncRemote.update()`: re-evaluate filter visibility for the affected task and refresh empty-filter state.

### 5. Standalone Panel Window as Default & Polish
- Change `Settings.iconClickAction` default from `'default'` to `'window'` in `src/common/settings.ts`.
  - Note: `src/background/init.ts` already listens to `iconClickAction` and calls `browser.browserAction.setPopup({ popup: value !== 'default' ? '' : null })`, so setting the default to `'window'` automatically enables `browserAction.onClicked` -> `openPanelIn('window')` while still restoring `default_popup` whenever a user chooses `'default'` in Options.
- Update `windowSizes['/panel/panel.html']` in `src/background/open-window.ts` from `[500, 350]` to `[640, 480]`.
- For `/panel/panel.html` standalone windows, always restore saved `windowExtents./panel/panel.html` size/position when present (clamped to sane minimums if needed) even when global `windowSize`/`windowPosition` are left at `'default'`/`'parentCenter'`, while continuing to respect global `windowSize`/`windowPosition` for `/dialog/create.html` and `/dialog/edit.html`. Save panel window extents on resize/unload in `src/common/base.ts` (and/or debounced `resize`) so window bounds survive abrupt close.
- Update `activateWindow()` in `src/panel/panel.ts` to inspect the current window state via `browser.windows.get(tab.windowId!)` and pass `{ focused: true, ...(win.state === 'minimized' ? { state: 'normal' } : {}) }` to `browser.windows.update(...)`.
- Tag the document root with the view surface mode (e.g. `document.documentElement.dataset.panelMode = 'popup' | 'window' | 'tab' | 'sidebar'`) once `browser.windows.getCurrent()` / `browser.tabs.getCurrent()` resolves, and apply `#panel-size-request { width: 450px }` only in toolbar popup mode (`max-width: 100%` or omitted in window/tab/sidebar) so resizing a standalone window narrower than `450px` never triggers horizontal scrollbars.

## Risks / Trade-offs

- **Default change impact on existing users**: Users who never explicitly saved `iconClickAction` will shift from toolbar popup to standalone window on upgrade. Mitigation: toolbar popup remains one click away in Options -> Interface -> Icon click action -> Default, and the right-click icon menu remains available.
- **Un-minimize behavior across desktop OS window managers**: Firefox's `browser.windows.update(id, { state: 'normal', focused: true })` un-minimizes on macOS/Windows/Linux, though some Wayland compositors may restrict focus stealing; passing `state: 'normal'` only when `win.state === 'minimized'` avoids accidentally un-maximizing a maximized window.
- **Dropdown focus/blur race**: Clicking a history item or its delete button fires `blur` on the filter input before `click`. Mitigation: handle `mousedown` with `event.preventDefault()` on dropdown items/buttons so the input does not prematurely blur and close the popover before the click registers.
- **Localization coverage**: New i18n keys (`skipConfirmDeleteFile`, `skipConfirmRemoveTask`, filter placeholder, empty-filtered message, history clear/remove titles) must be added to `src/_locales/en/messages.cson` (and `zh_CN` / other locales as appropriate, with English fallback).
