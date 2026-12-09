# Design

## Context

Output filenames are currently resolved in `src/background/filename-template.ts` using `*...*` expressions (`*name*`, `*base*`, `*ext*`, `*text*`, `*host*`, date/time, `*inum*`), falling back to `Settings.filenameTemplate` (`DEFAULT_FILENAME_TEMPLATE = '*name*'`) when a task's `filenameTemplate` is empty or ends with `/` or `\`. Resolved strings pass through `sanitizeFilenamePath()` in `src/background/filename.ts`, which replaces literal `%`, `/`, and `\` inside each path component, skips empty/`..` components, and keeps template subfolders confined to the destination root.

Two architectural constraints shape this design:
1. `src/background/filename-template.ts` imports `src/background/settings.ts`, which asserts it is running in the extension background page. Extension UI pages (`options.ts`, `task-form.ts`) cannot import `src/background/filename-template.ts` directly.
2. `src/_locales/zh_CN/messages.cson` is tested for strict key parity against `en/messages.cson` in `tests/unit/monitor-and-locales.test.ts`, and `ru/messages.cson` checks `baselineKeys`.

## Goals / Non-Goals

**Goals:**
- Support `%title` (only `%title`, never `*title*`) in filename templates while preserving all existing `*...*` expressions and sanitizing non-placeholder `%` characters.
- Capture and persist `tabTitle` on `TaskData` across webpage context menus, Create dialog submissions, and download monitor requests.
- Add configurable missing-title handling (`filenameMissingTitleMode`: `'strip'` default vs `'empty'`), stripping `-` and `_` separators (with adjacent horizontal spaces) on both sides of a missing `%title` or omitting an empty `%title/` folder segment.
- Share predefined templates, placeholder metadata, and pure template resolution between background and UI pages so Options can render a live preview and Create/Edit dialogs can pick presets or insert placeholders.

**Non-Goals:**
- Changing `*text*`, `substituteFilename` (`Content-Disposition` / `<a download>`), or OS component sanitization rules beyond `%title` resolution.
- Adding `*title*` or replacing existing `*...*` tokens with `%...` equivalents.
- Overwriting `S.filenameTemplate` when a user uses presets or placeholder pickers inside Create/Edit task dialogs.

## Decisions

### 1. Extract shared pure template core into `src/common/filename-template.ts`
- **Decision**: Move pure template resolution (`FilenameTemplateResolver` and `resolveFilenameTemplateString`), preset definitions (`FILENAME_TEMPLATE_PRESETS`), and curated placeholder list (`FILENAME_TEMPLATE_PLACEHOLDERS`) into `src/common/filename-template.ts`, accepting explicit `(data, defaultTemplate, missingTitleMode)` parameters without importing `src/background/settings.ts`. Keep `src/background/filename-template.ts` as a thin wrapper reading `S.filenameTemplate`, `S.filenameMissingTitleMode`, and `platformOS`, calling `sanitizeFilenamePath()`.
- **Rationale**: Allows `options.ts` and `task-form.ts` to share the exact preset catalog, placeholder tokens, and live preview logic (paired with `sanitizeFilenamePath` from `src/background/filename.ts`, which has no background-only imports) without tripping `src/background/settings.ts`'s background-page assertion.
- **Alternative considered**: Duplicating preset arrays and preview formatting in `options.ts`. Rejected to avoid drift between preview output and actual download filenames.

### 2. `%title` resolution and missing-title separator stripping
- **Decision**:
  - Add `tabTitle?: string` to `TaskData` (`src/common/task-data.ts`) and `filenameMissingTitleMode: 'strip' | 'empty' = 'strip'` to `Settings` (`src/common/settings.ts`).
  - Resolve `%title` **before** `*...*` expansion or alongside it, **before** `sanitizeFilenamePath()` runs:
    - If `(data.tabTitle || '').trim()` is non-empty, replace `%title` (case-sensitive `%title` token, or wait—match `/%title/g`) with `data.tabTitle.trim().replace(/[\\/]/g, '_')` (matching `expr_text` and `substituteFilename` single-component safety).
    - If missing/empty and `missingTitleMode === 'empty'`, replace `%title` with `''`.
    - If missing/empty and `missingTitleMode === 'strip'` (default), strip `%title` together with adjacent `-` / `_` separators and horizontal whitespace within the same path segment:
      - First omit empty `%title` folder segments (e.g., `%title/*name*` or `sub/%title/*name*` -> `*name*` or `sub/*name*`).
      - Within a component, match `/(?:[ \t]*[-_]+[ \t]*)?%title(?:[ \t]*[-_]+[ \t]*)?/g` -> `''`, and trim any leading/trailing spaces directly left at the component edge when `%title` was adjacent to whitespace (e.g. `%title *name*` -> `*name*`).
  - Update `resolveFilename` metadata check (`src/background/filename-template.ts`) and batch-folder detection (`src/dialog/task-form.ts`) from `/\*[\w.]+\*/` to `/\*[\w.]+\*|%title/` so templates containing `%title` are recognized as dynamic templates during multi-link submission.
- **Rationale**: Resolving `%title` before `sanitizeComponent()` preserves `%title` functionality while leaving `sanitizeComponent()`'s `%` -> `_` replacement intact for `%20`, `100%`, and other literal `%` occurrences. Updating `task-form.ts` prevents `"%title"` from being rewritten into `"%title/"` on multi-link submission.
- **Alternative considered**: Running `sanitizeComponent()` first or supporting `*title*`. Rejected because `sanitizeComponent()` strips `%`, and `*title*` conflicts with Markdown formatting.

### 3. Capturing `tabTitle` across entry points
- **Decision**:
  - **Webpage context menu (`src/background/webpage-menu.ts`)**: Extend `WebpageMenuTabInfo` with `title?: string`. Populate `tabTitle: tab?.title || undefined` on `TaskData` in direct/paused actions and append `tabTitle` query param in `buildOptionsDialogUrl()` when non-empty.
  - **Create dialog (`src/dialog/create.ts`)**: In `appendTabOption(tab)`, store `option.dataset['title'] = tab.title || ''`. In `taskForm.getDataList`, attach `tabTitle` from `referrerSelect.selectedOptions[0]?.dataset['title'] || undefined`.
  - **Edit / Options dialog (`src/dialog/edit.ts`)**: When `taskId === undefined`, read `searchParams.get('tabTitle')` and include `{ tabTitle }` in `taskForm.getDataList` (without exposing a separate editable `tabTitle` form input). Existing tasks loaded by `taskId` already retain `data.tabTitle` on `TaskData`, so `Task.editData()` preserves it automatically.
  - **Download monitor (`src/background/monitor.ts`)**: When `tabId >= 0`, query `browser.tabs.get(tabId)` safely in a helper (`resolveTabTitle(tabId)`), ignoring `about:blank` tabs (`tab.url === 'about:blank'` or `tab.title === 'about:blank'`) and errors. In `downloadDirectly` mode, await the helper before `Task.create(...)` and `closeBlankTab()`; in `askForOptions` mode, include `tabTitle` in `completeData` and in `edit.html` query params.
- **Rationale**: Covers all interactive and automatic webpage download flows while persisting `tabTitle` on `TaskData` so `MultithreadedTask` header-time `Content-Disposition` re-resolution (`resolveFilename({ ...this.data, ...newData })`) continues using the original tab title.

### 4. Predefined templates and UI sync (`Options` and `task-form`)
- **Decision**:
  - Predefined catalog in `src/common/filename-template.ts`:
    1. `default`: `*name*`
    2. `titlePrefix`: `%title - *name*`
    3. `titleFolder`: `%title/*name*`
    4. `hostFolder`: `*host*/*name*`
    5. `datePrefix`: `*year*-*month.00*-*day.00*_*name*`
    6. `dateFolder`: `*year*-*month.00*-*day.00*/*name*`
    Plus sentinel option `custom`.
  - **Options (`src/options/options.pug`, `src/options/options.ts`)**:
    - Add a Filename Template section in Options (General tab) containing:
      - Preset `<select>` (`#filename-template-preset`) synced bidirectionally with the always-visible text `<input data-key="filenameTemplate">` (placeholder `*name*`). Selecting a preset updates the input and saves `S.filenameTemplate`; typing into the input saves `S.filenameTemplate` (defaulting resolution to `*name*` if blank) and selects the matching preset or `custom`.
      - Missing-title `<select data-key="filenameMissingTitleMode">` with options `strip` (default) and `empty`.
      - Live preview element (`#filename-template-preview`) rendered using `resolveFilenameTemplateString` + `sanitizeFilenamePath` with deterministic sample data (e.g., tab title `"Example Page"`, URL `"https://example.com/downloads/archive.zip"`).
  - **Create / Edit dialog (`src/dialog/task-form.pug`, `src/dialog/task-form.ts`)**:
    - Add a compact preset `<select>` (whose default neutral option leaves the input untouched/blank so global `S.filenameTemplate` applies) and a placeholder-insert `<select>` or quick-insert picker (`%title`, `*name*`, `*base*`, `*ext*`, `*host*`, date tokens) next to `[data-key="filenameTemplate"]`.
    - Inserting a placeholder inserts at the input's selection range (`selectionStart`/`selectionEnd`) or appends if unfocused, and triggers `input` event.
    - When `task-form` has class `.readonly`, disable these picker controls alongside `[data-key]` inputs.

## Risks / Trade-offs

- **Download monitor async `tabs.get(tabId)`**: `monitorDownloadListener` already returns `BlockingResponse | Promise<BlockingResponse>`, so awaiting `browser.tabs.get(tabId)` when `tabId >= 0` adds a small local IPC hop before `Task.create` / opening the prompt. Mitigate by skipping `tabs.get` when `tabId < 0` and wrapping in `try/catch` so closed/inaccessible tabs never block interception.
- **Infix `%title` separator stripping**: Stripping `-`/`_` on both sides of `%title` in `"*year* - %title - *name*"` would collapse both separators (`"*year**name*"` or `"*year* *name*"`) if both sides are stripped unconditionally. Document clearly that edge/pair stripping removes `-`/`_` on both sides as specified, while keeping `empty` mode available when exact literal spacing is wanted.
- **Locale test parity**: New i18n keys added to `src/_locales/en/messages.cson` must also be translated in `src/_locales/zh_CN/messages.cson` and accounted for in `tests/unit/monitor-and-locales.test.ts` so baseline locale checks remain green.
