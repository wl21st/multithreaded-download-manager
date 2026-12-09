# Tasks

## 1. Single-RPC Background Init & Preloaded Form Helpers

- [x] 1.1 Add `getEditDialogInitData(taskId?: number)` to `BackgroundRemote` in `src/background/background.ts` returning `{ taskData, settings, os, fallbackEncoding }` from in-memory `S`, `Task.get(taskId)?.data`, `platformOS`, and `document.characterSet` (awaiting `localSettings.initialization`, `filenameRequirementsInitialized`, and `Task.initialization` when `taskId !== undefined`); verify with RPC unit/integration tests in `tests/integration/background-rpc.test.ts`.
- [x] 1.2 Cache `browser.runtime.getPlatformInfo()` in `src/common/common.ts` and extend `TaskFormElement.init()` / `loadDefaultNetworkOptions()` in `src/dialog/task-form.ts` to accept preloaded settings and `os` while remaining backwards-compatible with `src/dialog/create.ts`; verify existing `create.ts` and `task-form.ts` tests in `tests/unit/dialog-create-and-form.test.ts` pass.

## 2. Readiness Gate, Single-Pass Suggestions & Fast-Enter Fix

- [x] 2.1 Refactor `initEditDialog()` in `src/dialog/edit.ts` and `.task-form.initializing` styling in `src/dialog/edit.styl` to:
  - gate `.task-form` with `.initializing` (`visibility: hidden`), `submitButton.disabled = true`, and a `formReady` guard in `onKeyDown` / `submit`,
  - fetch initial state via `backgroundRemote.getEditDialogInitData(taskId)` (with parallel fallback if `undefined`),
  - run `showFilenameSuggestions()` once after settings/OS/encoding resolve (preserving `input` listeners for user edits),
  - reveal `.task-form`, update `submitButton.disabled`, and call `focusSubmitIfAllowed()` in `finally`;
  add unit tests in `tests/unit/dialog-create-and-form.test.ts` verifying premature `Enter` while async init is pending does not jump focus onto `maxThreads` (`4`) or `url`, `Enter` submits cleanly once ready, and only a single suggestion refresh / single init batch runs.

## 3. End-to-End Verification

- [x] 3.1 Run `npm run check` (`npm run typecheck && npm test && npm run build`) and `uv run --with selenium python tests/firefox-edit-dialog-smoke.py`, confirming all unit/integration tests and Firefox smoke scenarios (immediate `Enter`, Top 5 suggestions, `?id=` editable/readonly, and dark theme) pass.
