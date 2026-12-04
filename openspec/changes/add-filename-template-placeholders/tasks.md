# Tasks

## 1. Shared Data Model and `%title` Template Engine

- [x] 1.1 Add `tabTitle?: string` to `TaskData` in `src/common/task-data.ts` and `filenameMissingTitleMode: 'strip' | 'empty' = 'strip'` to `Settings` in `src/common/settings.ts`, and verify `npm run typecheck` passes.
- [x] 1.2 Create `src/common/filename-template.ts` exporting pure template resolution (`FilenameTemplateResolver`, `resolveFilenameTemplateString`), `FILENAME_TEMPLATE_PRESETS`, and `FILENAME_TEMPLATE_PLACEHOLDERS` with `%title` expansion (`%title` only; `*title*` rejected), `'strip'` (omitting `-`/`_` separators on both sides and empty `%title/` segments) vs `'empty'` missing-title modes, and wrap it in `src/background/filename-template.ts` with `S` settings and `sanitizeFilenamePath`; verify `resolveFilename` metadata checks handle `%title` templates without breaking literal `%` sanitization.
- [x] 1.3 Add unit tests in `tests/unit/filename-template.test.ts` covering `%title`, `*title*` error handling, mixed `%title` + `*...*` syntax, literal `%` sanitization, Unicode and traversal confinement in `tabTitle`, `%title/*name*` subfolders, and `'strip'` vs `'empty'` missing-title modes, and verify the test suite passes.

## 2. Browser Tab Title Capture Across Entry Points

- [x] 2.1 Update `src/background/webpage-menu.ts` (`WebpageMenuTabInfo.title`, `buildOptionsDialogUrl`, `handleWebpageMenuAction`) to pass `tabTitle` on created tasks and options-dialog URLs, and verify with unit tests in `tests/unit/webpage-menu.test.ts`.
- [x] 2.2 Update `src/dialog/create.ts` and `src/dialog/edit.ts` to capture and forward `tabTitle` from the selected referrer tab or `edit.html` query parameters into created tasks, and verify `tabTitle` forwarding and `Content-Disposition` / edit re-resolution in `tests/unit/dialog-create-and-form.test.ts` and integration coverage.
- [x] 2.3 Update `src/background/monitor.ts` to look up `tabTitle` via `browser.tabs.get(tabId)` when `tabId >= 0` (ignoring `about:blank` and unavailable tabs) for both `downloadDirectly` and `askForOptions` flows, and verify with tests in `tests/unit/monitor-and-locales.test.ts`.

## 3. Options UI, Task Form Pickers, and Localization

- [x] 3.1 Add English (`src/_locales/en/messages.cson`) and Simplified Chinese (`src/_locales/zh_CN/messages.cson`) localization keys for template presets, custom pattern input, live preview, missing-title mode options, and placeholder pickers (updating `tests/unit/monitor-and-locales.test.ts` baseline tracking as needed), and verify locale parity tests pass.
- [x] 3.2 Add the default filename template preset selector, always-visible editable pattern input (`data-key="filenameTemplate"`), missing-title mode selector (`data-key="filenameMissingTitleMode"`), and live output preview in `src/options/options.pug`, `src/options/options.ts`, and `src/options/options.styl`, and verify preset/custom sync, blank fallback to `*name*`, and preview rendering with unit tests and `npm run build`.
- [x] 3.3 Add the per-task preset selector and placeholder picker to `src/dialog/task-form.pug`, `src/dialog/task-form.ts`, and `src/dialog/task-form.styl`, update batch-folder template detection to recognize `%title`, lock pickers in `.readonly` mode, and verify in `tests/unit/dialog-create-and-form.test.ts` that global `S.filenameTemplate` remains unchanged.

## 4. End-to-End Verification

- [x] 4.1 Run `npm run check` (`typecheck`, full unit + integration tests, and production `build`) and `openspec validate "add-filename-template-placeholders" --strict`, verifying all checks pass cleanly.
