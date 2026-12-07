# Proposal

## Why

The Edit Task dialog (`dialog/edit.html`) renders its controls across several visible reflows and suffers from a fast-`Enter` validation race: it leaves `required` network fields (`maxThreads`, `minChunkSize`) empty while `void taskForm.loadDefaultNetworkOptions()` runs in the background, runs `showFilenameSuggestions()` twice (first with hardcoded defaults, then again after loading settings/OS/fallback encoding), and fires 5–6 separate `browser.storage.local.get` calls and 2 `getPlatformInfo()` calls across `task-form.ts` and `edit.ts`. When a user presses `Enter` immediately after the dialog appears, HTML5 constraint validation aborts submission on the still-empty `required` `maxThreads` input and moves cursor focus onto `maxThreads` (which moments later receives `4`), instead of submitting the download.

## What Changes

- Add a single memory-backed `BackgroundRemote.getEditDialogInitData(taskId?)` RPC in `src/background/background.ts` that returns `{ taskData, settings, os, fallbackEncoding }` in one round-trip from the background page's in-memory `S`, `Task.get(id)?.data`, cached `platformOS`, and `document.characterSet` (with a parallel `remoteSettings`/`getPlatformInfo`/`getTaskData` fallback when `getEditDialogInitData` is unavailable in isolated unit-test mocks).
- Cache `browser.runtime.getPlatformInfo()` in `src/common/common.ts` and allow `TaskFormElement.init()` / `loadDefaultNetworkOptions()` in `src/dialog/task-form.ts` to consume preloaded settings and platform OS without firing duplicate IPCs or breaking `src/dialog/create.ts`.
- Remove the redundant initial `refresh()` pass in `showFilenameSuggestions()` so Top 5 human-entropy suggestions and `filenameTemplate` defaults are computed and rendered once with the real loaded settings, platform OS, and fallback encoding.
- Gate form readiness (`.task-form.initializing` hidden via `visibility: hidden`, `.submit` disabled, and `Enter` submission ignored until populated) so the dialog reveals in one clean frame and pressing `Enter` immediately after opening never triggers premature HTML5 validation that moves focus onto `maxThreads` (or `url` in `?id=` mode).

## Capabilities

### New Capabilities
- `edit-task-dialog`: Single-RPC memory-backed initialization, readiness-gated `Enter`/submit handling that prevents premature `maxThreads` validation focus jumps, and single-pass flicker-free display for `dialog/edit.html`.

### Modified Capabilities
<!-- None in openspec/specs/. -->

## Impact

- Targets `src/background/background.ts`, `src/common/common.ts`, `src/dialog/edit.ts`, `src/dialog/edit.styl`, `src/dialog/task-form.ts`, unit tests in `tests/unit/dialog-create-and-form.test.ts` and `tests/integration/background-rpc.test.ts`, and Firefox smoke checks in `tests/firefox-edit-dialog-smoke.py`.
- Preserves `src/dialog/create.ts` (`create.html`) behavior, existing Top 5 human-entropy suggestion ranking, and dialog-scoped preset memory.
