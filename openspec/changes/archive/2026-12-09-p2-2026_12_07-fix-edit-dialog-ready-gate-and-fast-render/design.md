# Design

## Context

See `proposal.md` for motivation and `specs/edit-task-dialog/spec.md` for observable requirements.

Relevant current structure:
- The background page already keeps in memory:
  - `S` (`localSettings`, ready after `localSettings.initialization`),
  - `Task.get(id)?.data` (ready after `Task.initialization`),
  - `platformOS` (cached at startup via `filenameRequirementsInitialized` in `src/background/filename-template.ts`),
  - `document.characterSet` (`fallbackEncoding` in `src/background/background.ts`).
- `src/dialog/edit.ts` (`initEditDialog`):
  - Attaches `document.addEventListener('keydown', onKeyDown)` synchronously while `submitButton.disabled` is `false`.
  - For `taskId !== undefined`, awaits `backgroundRemote.getTaskData(taskId)` sequentially, then calls `showFilenameSuggestions(..., false)`.
  - For `taskId === undefined`, calls `void taskForm.loadDefaultNetworkOptions()` (unawaited) and immediately calls `focusSubmitIfAllowed()`, focusing `.submit` while `maxThreads` and `minChunkSize` (`required` in `src/dialog/task-form.pug`) are still `""`. Pressing `Enter` before `loadDefaultNetworkOptions()` resolves triggers HTML5 validation on `maxThreads`, moving focus onto `maxThreads` right before `loadDefaultNetworkOptions()` writes `'4'`.
  - `showFilenameSuggestions()` runs `refresh()` immediately with default `new Settings()` and `os = 'win'`, then awaits `remoteSettings.load([...])` + `getPlatformInfo()` (+ optional `getFallbackEncoding()`), and runs `refresh()` a second time.
  - Monitor mode (`portName`) separately calls `remoteSettings.get('monitorDownloadShowBuiltinActions')`.
- `src/dialog/task-form.ts` (`TaskFormElement.init` & `loadDefaultNetworkOptions`) independently calls `movePlatformSubmitButton()` (`browser.runtime.getPlatformInfo()`), `remoteSettings.get('showAddPaused')`, `remoteSettings.load(NETWORK_OPTIONS_KEYS)`, and sequentially `remoteSettings.get('rememberLastNetworkOptions')`.

## Goals / Non-Goals

**Goals:**
- Replace the 5–8 client-side IPCs in `edit.ts` + `task-form.ts` with a single memory-backed `BackgroundRemote.getEditDialogInitData(taskId?)` RPC (with a parallel client-side fallback for isolated unit tests that don't mount `BackgroundRemote`).
- Guarantee that pressing `Enter` during or right after dialog open never hits unpopulated `required` inputs (`maxThreads`, `minChunkSize`, or `url` in `?id=` mode).
- Collapse `edit.html` rendering into a single `refresh()` + single reveal frame without breaking `src/dialog/create.ts`.

**Non-Goals:**
- Changing `src/dialog/create.ts` (`create.html`) tab/provider lifecycle (`task-form.ts` changes remain optional/backwards-compatible).
- Changing theme/customCSS bootstrap or CSS `@import` handling (handled by `optimize-dialog-theme-and-css-bootstrap`).

## Decisions

### 1. Single memory-backed `BackgroundRemote.getEditDialogInitData(taskId?)` RPC
- **Decision**:
  - Add `getEditDialogInitData(taskId?: number)` on `BackgroundRemote` (`src/background/background.ts`):
    - Awaits `localSettings.initialization`, `filenameRequirementsInitialized`, and (only when `taskId !== undefined`) `Task.initialization`.
    - Returns `{ taskData: taskId !== undefined ? Task.get(taskId)?.data : undefined, settings: { ...pick needed fields from S... }, os: platformOS, fallbackEncoding: document.characterSet }`.
  - Note: Include all settings fields needed by `edit.ts` and `task-form.ts`: `showAddPaused`, `maxThreads`, `minChunkSize`, `maxRetries`, `rememberLastNetworkOptions`, `filenameTemplate`, `filenameMissingTitleMode`, `legacyFilenameDetectURLEncoded`, `legacyFilenameDetectNonStandardURLEncoded`, `legacyFilenameEncoding`, `monitorDownloadShowBuiltinActions`.
  - In `src/dialog/edit.ts`, call `backgroundRemote.getEditDialogInitData(taskId)`. If it returns `undefined` (for example in unit tests that stub `getTaskData` / `storage.local` without registering the new method), fall back cleanly to one parallel `Promise.all([remoteSettings.load(keys), getPlatformOS(), taskId !== undefined ? backgroundRemote.getTaskData(taskId) : Promise.resolve(undefined)])` (+ conditional `getFallbackEncoding()`).
- **Rationale**: In production, the background page already holds every one of these values in RAM, so `edit.html` receives everything in **1 IPC** with zero `browser.storage.local.get` and zero `getPlatformInfo()` calls, while keeping isolated unit tests seamless.
- **Alternative considered**: Passing `Settings` + `TaskData` via URL query params from `panel.ts` / `monitor.ts`. Rejected because query params expose URLs/titles/settings in window URLs, bloat URL length, and don't help `openPopupWindow` from background/context menus consistently.

### 2. Cached `getPlatformOS()` + preloaded `TaskFormElement` options
- **Decision**:
  - Add a cached `getPlatformOS()` helper in `src/common/common.ts` (caching the `browser.runtime.getPlatformInfo()` promise) and accept optional `platformOS` / `showAddPaused` in `TaskFormElement.init(options?)` and optional preloaded `{ ...NETWORK_OPTIONS_KEYS, rememberLastNetworkOptions }` in `TaskFormElement.loadDefaultNetworkOptions(preloaded?)`.
  - `movePlatformSubmitButton(os, ...nodes)` (or keeping `movePlatformSubmitButton(...nodes)` reading cached `getPlatformOS()`) executes synchronously when `os` is already supplied/cached.
- **Rationale**: Keeps `src/dialog/create.ts` untouched while letting `edit.ts` avoid duplicate `getPlatformInfo()` and `storage.local` IPCs.

### 3. Readiness gate + single-pass `showFilenameSuggestions()`
- **Decision**:
  - At the start of `initEditDialog()`:
    - Add `initializing` class to `taskForm` (`.task-form.initializing { visibility: hidden }` in `src/dialog/edit.styl`), set `submitButton.disabled = true`, and track `let formReady = false` checked in `onKeyDown` (and form `submit` guard).
  - After the single `getEditDialogInitData` (or fallback) resolves:
    - Populate task fields (or network defaults), `.add-paused`, `.continue-open`/`.continue-save` visibility, platform button order, `.readonly` state, and run `showFilenameSuggestions()` **once** (no pre-load `refresh()` with `os = 'win'` / default `Settings()`).
    - In `finally`: set `formReady = true`, remove `initializing` from `taskForm`, set `submitButton.disabled = taskForm.classList.contains('readonly')`, and if not `.readonly` and still active/valid, call `focusSubmitIfAllowed()`.
- **Rationale**: Using `visibility: hidden` keeps form sizing intact for popup layout while hiding all intermediate DOM updates; disabling `.submit` and gating `onKeyDown` until `formReady` makes it impossible for an early `Enter` to invoke HTML5 constraint validation against an empty `maxThreads` or `url`.

## Risks / Trade-offs

- **Unit tests mocking only `getTaskData` (`tests/unit/dialog-create-and-form.test.ts`)** → The `getEditDialogInitData` fallback path (when `getEditDialogInitData` returns `undefined` from `remoteProxy`'s missing-receiver/undefined handling) keeps existing mocks working without requiring every legacy test to mock `getEditDialogInitData`, while new tests explicitly verify both `getEditDialogInitData` and the pending-promise fast-`Enter` race.
- **Error resilience** → Always clear `.task-form.initializing` in `finally` (and fall back to safe defaults if an IPC rejects) so the dialog never gets stuck invisible.
