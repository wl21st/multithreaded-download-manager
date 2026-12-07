# Proposal

## Why

Even after optimizing `dialog/edit.html` bootstrap and readiness gating, headed Firefox benchmarks show that `browser.windows.create({ type: 'popup' })` still dominates Panel → Edit latency (`~110–125 ms` on an idle window and longer on busy desktop sessions) because Firefox constructs a brand-new OS popup window every time the user edits a task from the panel.

## What Changes

- Embed an in-panel Edit Task modal (`#edit-task-modal`) inside `src/panel/panel.pug` reusing `src/dialog/task-form.pug`, styled for light/dark themes and responsive widths (including 450px `browserAction` popups as well as tabs/windows/sidebars).
- Preload and cache edit suggestion context (`settings`, `os`, `fallbackEncoding`) once in `src/panel/panel.ts` (invalidated on `browser.storage.onChanged`) so clicking **Edit** (button or context menu) populates the modal synchronously from `XTaskElement.data` and displays immediately without spawning a new popup window.
- Extract shared existing-task form population and `Enter`/focus helpers from `src/dialog/edit.ts` (and `onClose` / `collapsedStorageKey` options in `src/dialog/task-form.ts`) so `dialog/edit.html` and `#edit-task-modal` share one code path, including Top 5 filename suggestions, preset memory, `.save-recovery`, `.no-range`, `.readonly`, `Esc` dismissal, and live background task sync.

## Capabilities

### New Capabilities
- `edit-task-dialog`: In-panel Edit Task modal in `panel.html` eliminating popup window creation for Panel → Edit while preserving all editable/read-only behaviors.

### Modified Capabilities
<!-- None in openspec/specs/. -->

## Impact

- Targets `src/panel/panel.pug`, `src/panel/panel.styl`, `src/panel/panel.ts`, `src/common/theme/dark.styl`, `src/dialog/edit.ts`, `src/dialog/task-form.ts`, unit tests in `tests/unit/`, and Firefox smoke/benchmark checks in `tests/firefox-edit-dialog-smoke.py`.
- Keeps `dialog/edit.html` intact for context-menu "Download with options" and download-monitor prompts.
