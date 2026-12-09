# Design

## Context

See `proposal.md` for motivation and `specs/edit-task-dialog/spec.md` for observable requirements.

Relevant current structure:
- `src/dialog/edit.pug` includes `src/dialog/task-form.pug`, which renders `form.task-form(is='task-form')` with `button.submit.dialog-button.if-not-readonly(type='submit')` (**Download** / **OK**) and `.filename-template-tools` (`select.filename-preset-select`, `select.filename-placeholder-select`).
- `src/common/filename-template.ts` exports pure `resolveFilenameTemplateString()` and `FILENAME_TEMPLATE_PRESETS`, and `src/background/filename.ts` exports `sanitizeFilenamePath()`, both safe to import from UI pages (already used together in `src/options/filename-template-options.ts`).
- `src/background/monitor.ts` opens `dialog/edit.html?portName=...&filenameTemplate=<resolvedFilename>`, where `completeData.substituteFilename` holds the `Content-Disposition` filename but is not currently forwarded in URL search params.
- `src/dialog/task-form.ts` persists dialog-local UI state in `localStorage` keyed by `location.pathname` (`networkOptionsCollapsed.${location.pathname}`), and is shared with `src/dialog/create.ts` (`create.html`).
- `tests/unit/monitor-and-locales.test.ts` enforces key parity between `src/_locales/en/messages.cson` and `src/_locales/zh_CN/messages.cson`.

## Goals / Non-Goals

**Goals:**
- Ensure pressing `Enter` in `dialog/edit.html` reliably activates `button.submit` from `document.body`, `<select>`, and `<input>` controls (with HTML5 constraint validation), while respecting `.readonly`, IME composition, and focused interactive controls (`<button>`, `<a>`, `<summary>`, `<textarea>`).
- Emphasize `.task-form:not(.readonly) .submit` visually in both light (`src/dialog/task-form.styl`) and dark (`src/common/theme/dark.styl`) themes.
- Forward `substituteFilename` from `src/background/monitor.ts` to `dialog/edit.html` so local template resolution works identically for URL-derived and `Content-Disposition`-derived names.
- Compute and rank up to the **Top 5** distinct resolved filename candidates by human-readability/human-entropy in a suggestion `<select>` combo, always defaulting new/monitored `edit.html` opens to the highest-scoring suggestion while keeping `filename-preset-select` synced and persisted in `localStorage`.

**Non-Goals:**
- Changing `src/dialog/create.ts` (`create.html`) preset persistence, suggestion UI, or `Enter`-key behavior across its `#url-providers` tabs.
- Breaking existing `?filenameTemplate=...` and `?tabTitle=...` search params sent by `src/background/monitor.ts`.
- Mutating `Settings.filenameTemplate` (global default) from dialog interactions.

## Decisions

### 1. Dialog-level `Enter` handling + initial focus on `edit.html`
- **Decision**: In `src/dialog/edit.ts` (or a scoped capability enabled by `edit.ts`), attach a `keydown` listener on `document` for `event.key === 'Enter'`:
  - Return early if `event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey`.
  - Return early if `taskForm.classList.contains('readonly')` or `submitButton.disabled`.
  - Let `target = event.target as HTMLElement | null`. If `target?.closest('button, a, summary, textarea')` matches, return early so those controls execute their native action/newline.
  - Otherwise, if `!target?.closest('input')` (covering `document.body` and `<select>` controls such as `.filename-suggestion-select`, `.filename-preset-select`, `.filename-placeholder-select`), call `event.preventDefault()` and submit via `taskForm.requestSubmit?.(submitButton)` with fallback to `submitButton.click()`.
  - Focus `submitButton` on initial load when not `.readonly` (and after `getTaskData` resolves for `?id=`, if focus is still on `document.body`).
- **Rationale**: Preserves HTML5 constraint validation (`url`, `checksum`, `maxThreads`), avoids double-submit from `<input>`, and keeps `create.html` isolated.
- **Alternative considered**: Adding `autofocus` alone. Rejected because moving focus to `<select>` or clicking the dialog background would still fail to submit on `Enter`.

### 2. Primary button styling
- **Decision**: Style `.task-form:not(.readonly) .submit` in `src/dialog/task-form.styl` (e.g., `#0060df` background, white text, matching border, hover/active states) and ensure compatible contrast/focus outlines in `src/common/theme/dark.styl`.
- **Rationale**: Clearly identifies **Download** / **OK** as the Enter-key default action without breaking `movePlatformSubmitButton()`.

### 3. Passing `substituteFilename` from `monitor.ts`
- **Decision**: In `src/background/monitor.ts` (`openPrompt`), when `completeData.substituteFilename` is non-empty, set `params.set('substituteFilename', completeData.substituteFilename)` alongside existing `filenameTemplate` and `tabTitle` params.
- **Rationale**: Lets `edit.html` run `resolveFilenameTemplateString()` accurately against the real `Content-Disposition` filename instead of falling back to URL path segments (e.g. `download?id=123`), while remaining additive and backwards-compatible with existing `monitor.ts` unit tests.

### 4. Local template resolution, human-entropy scoring, and Top 5 suggestion combo
- **Decision**: Extract a pure helper module (e.g. in `src/common/filename-template.ts` or `src/dialog/filename-suggestions.ts`) that:
  1. Builds candidate template entries for `(url, tabTitle, substituteFilename, creationDate, prefilledFilename?, rememberedPresetId?)`:
     - All `FILENAME_TEMPLATE_PRESETS` (`default` -> `*name*`, `titlePrefix` -> `%title - *name*`, `titleFolder` -> `%title/*name*`, `hostFolder` -> `*host*/*name*`, `datePrefix`, `dateFolder`).
     - If Monitor passed a `prefilledFilename` distinct from the resolved presets, include it as an explicit literal candidate.
  2. Resolves each candidate via `resolveFilenameTemplateString()` + `sanitizeFilenamePath()`, skipping empty results and deduplicating candidates that resolve to the exact same output path (preferring the cleaner/remembered template when two templates collapse to identical output, such as `%title - *name*` collapsing to `*name*` when `tabTitle` is empty).
  3. Scores each distinct resolved candidate with a simple deterministic **human-entropy / readability** function:
     - Evaluates stem tokens (Unicode letter runs vs digits/hex/UUIDs) and path context:
       - **Penalizes** generic placeholders (`download`, `file`, `attachment`, `document`, `export`, `output`, `index`, `default`, `untitled`, `blob`, `data`, `temp`, `tmp`, `get`, `fetch`), pure numeric stems, UUIDs, and long opaque hex/random tokens.
       - **Penalizes** known boilerplate page titles in `tabTitle` (e.g., empty, `about:blank`, `downloading...`, `index of`) or duplicate tokens already present in `*name*` so `%title` doesn't win purely by repeating noise.
       - **Rewards** distinct readable word tokens (2+ letters / non-ASCII CJK letters) and informative non-redundant context (like a descriptive `tabTitle` pairing with an opaque `*name*`), with a small tie-breaker bonus for the user's remembered preset and/or clean concise paths when `*name*` already has high human entropy.
  4. Sorts descending by score and keeps the **Top 5** distinct candidates.
- **UI & Override Flow (`task-form.pug` / `task-form.ts` / `edit.ts`)**:
  - Add `select.filename-suggestion-select` (hidden unless populated by `edit.ts`, so `create.html` stays unaffected or shows only when initialized). Each `<option>` displays the resolved filename (e.g., `Release Notes - guide.pdf`) and stores the candidate template value (e.g., `%title - *name*`).
  - On `edit.html` open when `taskId === undefined`:
    - Always default to the **highest-scoring** Top 5 suggestion (`suggestionSelect.selectedIndex = 0`), populating `filenameInput.value` with that candidate's template and dispatching `'input'` so `presetSelect` stays synced (e.g., `'titlePrefix'`).
    - When Monitor passed a pre-filled filename (`searchParams.get('filenameTemplate')`) and the chosen top candidate differs from it, display the pre-filled filename in `.original-filename-label` for visibility.
  - On `edit.html` open when `taskId !== undefined`:
    - Load the existing task's stored `filenameTemplate` via `loadFromTaskData()` (never overwrite with Top 5 suggestions); optionally still populate the Top 5 combo for manual override if editable, keeping its neutral/current selection unless changed.
  - **Human override & preset memory**:
    - Changing `suggestionSelect` sets `filenameInput.value` to the chosen candidate's template, dispatches `'input'` (syncing `presetSelect`), and updates `localStorage` (`filenamePreset.${location.pathname}`) if it matches a preset.
    - Changing `presetSelect` sets `filenameInput.value` to `preset.template`, keeps `presetSelect` on that preset, and saves `preset.id` in `localStorage` (cleared when choosing `""` or editing `filenameInput` away from presets).
    - Editing `filenameInput` syncs both `presetSelect` and `suggestionSelect` (selecting matching entry or `""`).

## Risks / Trade-offs

- **Native `<select>` Enter key while popup is open** -> On most browsers, `Enter` inside an open native `<select>` confirms the item without bubbling `keydown` to `document`; checking `event.defaultPrevented` avoids interfering, while closed `<select>` `Enter` submits cleanly. Verify manually in Firefox.
- **Scoring calibration (e.g., when `*name*` is already descriptive vs `%title`)** -> Because `%title - *name*` contains `*name*`, naive length/word counting would always favor `%title` prefixes. Making the scorer reward *marginal* human readability (boosting `%title` strongly when `*name*` is opaque/low-entropy, and keeping `*name*` competitive when `*name*` is already descriptive or `tabTitle` is boilerplate/redundant) avoids forcing noisy tab titles onto clean filenames; unit-test concrete cases (`download.zip` + good title, `Ubuntu-24.04.iso` + generic title, hex hash + good title, missing title).
- **Locale key parity** -> Any new i18n keys for the suggestion dropdown (and `en`/`zh_CN` parity) must pass `tests/unit/monitor-and-locales.test.ts`.
- **Unit test DOM fakes** -> Guard `requestSubmit?.()` with `.click()` fallback and safe `localStorage` access so `tests/unit/dialog-create-and-form.test.ts` runs cleanly.
