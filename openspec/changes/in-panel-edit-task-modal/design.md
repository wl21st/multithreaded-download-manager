# Design

## Context

See `proposal.md` for motivation and `specs/edit-task-dialog/spec.md` for observable requirements.

Relevant current structure:
- `src/panel/panel.ts` (`XTaskElement.action_edit`) calls `backgroundRemote.openPopupWindow('dialog/edit.html?id=' + this.taskId)`, even though `XTaskElement` already holds `this.data` in RAM.
- `src/dialog/edit.ts` owns `populateExistingTask`-equivalent logic (loading `TaskData` fields, `.file-size-label`, `.destination-label`, `.no-range`, `.original-filename-label`, `.save-recovery`, `TaskData.isEditable`, `showFilenameSuggestions`, `.readonly` locking) and `Enter` / focus handling.
- `src/dialog/task-form.ts` hardcodes `closeWindow` on submit and `.cancel` click, and `networkOptionsCollapsed.${location.pathname}` for `<details class="network-options">` persistence.

## Goals / Non-Goals

**Goals:**
- Open Panel → Edit inside `#edit-task-modal` in `panel.html` with zero popup window creation and zero blocking IPCs once `panel.html` has preloaded settings/OS.
- Share existing-task population, suggestion wiring, and `Enter` handling between `src/dialog/edit.ts` and `src/panel/panel.ts` with no duplicated logic.
- Fit cleanly in both narrow 450px `browser_action` popups (expanding popup min-height while open) and full-size panel tabs/windows/sidebars, in light and dark themes.

**Non-Goals:**
- Removing `dialog/edit.html` (still used for webpage context menu "Download with options" and download monitor prompts, as well as direct `?id=` URLs).

## Decisions

### 1. Share existing-task controller helpers from `src/dialog/edit.ts` + `onClose` in `TaskFormElement`
- **Decision**:
  - Extend `TaskFormInitOptions` in `src/dialog/task-form.ts` with `onClose?: () => void` (defaulting to `closeWindow`) and `collapsedStorageKey?: string` (defaulting to `` `networkOptionsCollapsed.${location.pathname}` ``).
  - Export a clean reusable helper `createEditTaskController(taskForm, options)` (or `populateExistingTaskInForm` + `bindEditFormKeyboard` + `resetTaskFormForEdit`) in `src/dialog/edit.ts` used by both `initEditDialog()` and `panel.ts`'s `#edit-task-modal`.
- **Rationale**: Keeps `.save-recovery`, `.no-range`, `.original-filename`, `.destination-label`, `.readonly`, Top 5 suggestions, preset memory, and `Enter` behavior identical across standalone and in-panel Edit without code duplication.

### 2. Preload edit context in `panel.ts` + cache invalidation via `storage.onChanged`
- **Decision**:
  - On `panel.ts` startup, fire `preloadEditContext()` (non-blocking): calls `backgroundRemote.getEditDialogInitData()` (falling back to `remoteSettings.load(...)` + `getPlatformOS()`).
  - Listen to `browser.storage.onChanged` (`areaName === 'local'`) for any key in `EDIT_DIALOG_SETTINGS_KEYS` to refresh/invalidate the cached context if settings change while the panel stays open in a tab/sidebar.
  - When `action_edit()` triggers, reuse the cached `{ settings, os, fallbackEncoding }` synchronously if already loaded (or await the in-flight preload) and `this.data` directly, resetting transient form state before populating.
- **Rationale**: Panel opens almost always happen at least tens of milliseconds before the user clicks a task's Edit icon, so clicking Edit runs completely synchronously in RAM (< 2 ms).

### 3. Modal presentation & Firefox `browser_action` popup sizing
- **Decision**:
  - Add `#edit-task-modal.modal-container(hidden)` in `src/panel/panel.pug` wrapping `.modal-dialog` (`.modal-header` + `include ../dialog/task-form.pug`) and link `../dialog/task-form.css` before `panel.css`.
  - Toggle `body.editing-task` (`min-height: 360px`) while the modal is open so a small `browser_action` popup expands smoothly to display the modal instead of clipping `position: fixed` inside a short task list, while `max-height: 100%; overflow: auto` keeps taller forms scrollable.
  - Guard `panel.ts` `keydown` (`Escape` closes `#edit-task-modal` only) and `TaskSyncRemote.remove(id)` (closes modal if the edited task was removed).

## Risks / Trade-offs

- **Reusing a single `<form>` instance across multiple edits** → Explicitly reset all `[data-key]` input values, `readOnly` flags, select `disabled` states, `.file-size-span.obsolete`, `hidden` metadata labels, `.submission-failures`, and CSS classes (`editing`, `readonly`, `no-range`, `monitor`, `submit-paused`) before every open, and ensure `input`/`change` listeners in `showFilenameSuggestions` are registered once (not stacked on each open!).
- **Narrow 450px popup layout** → Keep `#edit-task-modal` `width: 100%; max-width: 680px` and allow `.task-form` vertical scrolling; test in Firefox smoke checks.
