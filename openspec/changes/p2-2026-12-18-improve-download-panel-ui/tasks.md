# Tasks

## 1. Confirmation Bypass Settings & Panel Actions

- [x] 1.1 Add `skipConfirmDeleteFile = false` and `skipConfirmRemoveTask = false` to `Settings` in `src/common/settings.ts`, bind both checkboxes under the Interface tab in `src/options/options.pug`, and add matching i18n strings in `src/_locales/en/messages.cson` (and `zh_CN` where applicable); verify with `npm run typecheck` and `npm run build`.
- [x] 1.2 Wire `skipConfirmDeleteFile` and `skipConfirmRemoveTask` in `src/panel/panel.ts` (initial load + live `browser.storage.onChanged` updates) so `action_deleteFile` respects `skipConfirmDeleteFile` and `action_remove`, `#remove-selected`, and `#clear-failed-tasks` respect `skipConfirmRemoveTask` while keeping unrelated prompts (`confirmPauseIsStop`, `confirmReset`, `confirmRestartLegacyDirect`) intact; add unit tests under `tests/unit/` covering both settings (default `false`, enabled `true`, `FILE_NOT_FOUND` fallback, live storage change) and verify `node --test` passes for the new test file.

## 2. Toolbar Keywords Filter & Persisted History

- [x] 2.1 Implement a pure helper module `src/panel/panel-filter.ts` for whitespace-separated case-insensitive AND keyword matching on `filename` + `url` and history list management (commit trim/dedupe/cap at 20, suggestion filtering, single-entry removal, clear); add unit tests in `tests/unit/` covering all matching and history edge cases and verify `node --test` passes.
- [x] 2.2 Add the inline `#task-filter` input, clear button, history toggle, upward-opening `#task-filter-history` popover, and `#empty-filtered-tasks` notice to `src/panel/panel.pug`, with light and dark theme styles in `src/panel/panel.styl` and `src/common/theme/dark.styl` plus i18n strings in `src/_locales/en/messages.cson`; verify the compiled panel markup and stylesheets build cleanly via `npm run build`.
- [x] 2.3 Wire live keyword filtering, `browser.storage.local` (`panelFilterHistory`) persistence/sync, keyboard navigation (`ArrowUp`/`ArrowDown`/`Enter`/`Escape`), commit triggers (`Enter`, blur, task/toolbar interaction), and WYSIWYG visible-only selection (`Select all`, `Shift+Click`, auto-deselect on hide) and bulk clear actions (`#clear-completed-tasks`, `#clear-failed-tasks`) in `src/panel/panel.ts`; add unit/DOM tests covering filtering on create/update, WYSIWYG selection/clear, and dropdown keyboard/history interactions and verify `node --test` passes.

## 3. Standalone Panel Window Default & Polish

- [x] 3.1 Change `Settings.iconClickAction` default from `'default'` to `'window'` in `src/common/settings.ts`, update `/panel/panel.html` default size in `src/background/open-window.ts` from `[500, 350]` to `[640, 480]`, and restore/save standalone panel window extents (`windowExtents./panel/panel.html`) across opens in `src/background/open-window.ts` and `src/common/base.ts`; add unit tests covering default `iconClickAction`, `640x480` fallback sizing, and saved-bounds restoration, verifying `node --test` passes.
- [x] 3.2 Update `activateWindow()` in `src/panel/panel.ts` to check window state and pass `state: 'normal'` when restoring a minimized standalone window, and scope `#panel-size-request { width: 450px }` in `src/panel/panel.styl` to toolbar popup mode using a root panel-mode attribute so standalone windows resize smoothly below `450px` without horizontal overflow; verify with unit tests for minimized-window restoration and `npm run build`.

## 4. End-to-End Verification

- [x] 4.1 Run full project verification (`npm run check` — build, typecheck, lint, and full unit/integration test suite) and `openspec validate "p2-2026-12-18-improve-download-panel-ui"` to confirm all checks pass cleanly.

## Workflow follow-up

- Archive the change after implementation and review requirements are satisfied.
- Verify the archived result.
