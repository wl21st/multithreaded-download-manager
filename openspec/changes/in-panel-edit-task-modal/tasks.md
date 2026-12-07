# Tasks

## 1. Shared Edit Controller & Modal-Compatible `TaskFormElement`

- [x] 1.1 Add `onClose?: () => void` and `collapsedStorageKey?: string` to `TaskFormInitOptions` in `src/dialog/task-form.ts` (keeping `closeWindow` and `networkOptionsCollapsed.${location.pathname}` as defaults), and add a clean `resetForTaskLoad()` helper (or equivalent) so a shared `<form is="task-form">` instance can be cleanly reused across edits without leaking values, `readOnly`/`disabled` flags, or stacked event listeners.
- [x] 1.2 Refactor `src/dialog/edit.ts` to export reusable edit controller helpers (`bindEditFormActions`, `populateExistingTaskForm`, and one-time suggestion binding) shared between `initEditDialog()` and `src/panel/panel.ts`; verify existing `tests/unit/dialog-create-and-form.test.ts` cases continue passing.

## 2. In-Panel Edit Modal in `panel.pug` / `panel.styl` / `panel.ts`

- [x] 2.1 Add `#edit-task-modal.modal-container(hidden)` in `src/panel/panel.pug` (including `../dialog/task-form.css` and `../dialog/task-form.pug`), style it for light and dark themes (`src/panel/panel.styl`, `src/common/theme/dark.styl`) including `body.editing-task` popup height support and scrollable `.modal-dialog`.
- [x] 2.2 Wire `action_edit()` and `TaskSyncRemote.remove()` in `src/panel/panel.ts` to preload/invalidate `{ settings, os, fallbackEncoding }`, open `#edit-task-modal` instantaneously using `XTaskElement.data` without calling `openPopupWindow`, handle `Escape`/backdrop/close/submit cleanly, and verify with unit tests in `tests/unit/panel-edit-modal.test.ts` (covering editable submit, readonly locking, state reset across opens, Escape dismissal, and task removal).

## 3. End-to-End Verification & Headed Benchmark

- [x] 3.1 Update `tests/firefox-edit-dialog-smoke.py` (or add a Panel → Edit in-panel modal check alongside existing `?id=` tests) and run `npm run check`, `uv run --with selenium python tests/firefox-edit-dialog-smoke.py`, and a headed Firefox benchmark comparing `openPopupWindow` vs in-panel Edit modal latency.
