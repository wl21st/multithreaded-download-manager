# Tasks

## 1. Default Enter Submission and Primary Button Styling

- [x] 1.1 Update `src/dialog/edit.ts` (and `src/dialog/task-form.ts` if shared helpers are needed) to focus `button.submit` on open when not `.readonly` and attach a `document` `keydown` handler for `Enter`: submit via `requestSubmit(submitButton)` (with `.click()` fallback) from `document.body`, `<select>`, or non-interactive regions while skipping `.readonly`, `defaultPrevented`, `isComposing`, modifier keys, `<textarea>`, `<a>`, `<summary>`, and non-submit `<button>` controls; verify with unit tests in `tests/unit/dialog-create-and-form.test.ts` covering body, `<select>`, Cancel button, and `.readonly` Enter behavior.
- [x] 1.2 Add primary/default button styling for `.task-form:not(.readonly) .submit` in `src/dialog/task-form.styl` and compatible dark-theme contrast/focus rules in `src/common/theme/dark.styl`; verify `npm run build` compiles stylesheets cleanly.

## 2. Human-Entropy Filename Suggestions and Preset Memory

- [x] 2.1 Forward `completeData.substituteFilename` in `src/background/monitor.ts` (`openPrompt`) when non-empty without altering existing `filenameTemplate` or `tabTitle` params; verify existing and new monitor param assertions in `tests/unit/monitor-and-locales.test.ts` pass.
- [x] 2.2 Implement pure candidate resolution, deduplication, and human-entropy Top 5 ranking in `src/common/filename-template.ts` (using `resolveFilenameTemplateString()` + `sanitizeFilenamePath()`), covering generic/hash/numeric filenames vs descriptive filenames and `tabTitle` boilerplate handling; verify ranking behavior with unit tests in `tests/unit/` (e.g., `filename-template.test.ts`).
- [x] 2.3 Add `select.filename-suggestion-select` to `src/dialog/task-form.pug` (plus localization strings in `src/_locales/en/messages.cson`, `src/_locales/zh_CN/messages.cson`, and any other required locale baseline) and wire `src/dialog/task-form.ts` + `src/dialog/edit.ts` so:
  - new/monitored `edit.html` opens always default to the highest-scoring Top 5 suggestion (surfacing Monitor's pre-filled name in `.original-filename-label` when overridden),
  - `?id=` existing task opens preserve stored `filenameTemplate`,
  - `presetSelect` stays synced and persists the user's explicit preset choice in `localStorage` (`filenamePreset./dialog/edit.html`) without modifying `S.filenameTemplate` or `create.html`;
  verify all flows and `src/_locales/*` parity via unit tests in `tests/unit/dialog-create-and-form.test.ts` and `tests/unit/monitor-and-locales.test.ts`.

## 3. End-to-End Verification

- [x] 3.1 Run `npm run typecheck`, `npm test`, and `npm run build` and verify all type checks, unit/integration tests, and extension bundle outputs pass.
- [x] 3.2 Verify `dialog/edit.html` in Firefox via `tests/firefox-edit-dialog-smoke.py` (`uv run --with selenium python tests/firefox-edit-dialog-smoke.py`) across context menu "Download with options", Monitor "Ask for options", Panel "Edit" (editable and read-only states), and dark theme: `Enter` triggers **Download**/**OK** on open and from focused `<select>` dropdowns, highest-scoring Top 5 suggestion defaults on open while allowing manual overrides, and `.readonly` ignores `Enter`.
