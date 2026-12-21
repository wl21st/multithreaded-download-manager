# Proposal

## Why

Managing active and completed downloads in the main downloads panel currently requires repetitive `confirm()` dialogs when deleting files or clearing unfinished entries, provides no way to filter the task list by keywords, and opens by default inside a cramped toolbar popup that closes on outside click. Improving these three panel ergonomics together makes everyday task triage faster, safer, and far more comfortable for power users managing many downloads.

## What Changes

- Add two independent boolean settings (both defaulting to `false`, exposed under Options -> Interface and live-synced to open panels):
  - Skip confirmation when deleting downloaded files (`action_deleteFile`).
  - Skip confirmation when removing unfinished download entries (`action_remove`, `#remove-selected`, and `#clear-failed-tasks`).
- Add an inline keyword filter input inside the downloads panel `#toolbar` with case-insensitive, whitespace-separated AND matching against task `filename` and `url`, WYSIWYG visible-only selection and bulk clear actions, live updates as tasks arrive or change, and a dedicated empty-filter state.
- Add persisted keyword filter history (stored in `browser.storage.local`, capped at 20 deduplicated recent entries) presented in a custom upward-opening dropdown above the toolbar filter input with keyboard navigation, per-entry removal, and history clearing.
- Change the default `iconClickAction` setting from `'default'` (toolbar popup) to `'window'` (standalone `type: 'popup'` window) while keeping toolbar popup, tab, and sidebar selectable in Options.
- Polish standalone panel window behavior: larger default size (`640x480` instead of `500x350`), persistent panel window bounds, un-minimizing when re-activated via `activateWindow()`, and responsive layout below `450px` without horizontal overflow from `#panel-size-request`.

## Capabilities

### New Capabilities
- `download-panel-ui`: Main downloads panel interaction and presentation, including configurable confirmation bypasses for deleting files and removing entries, inline toolbar keyword filtering with persisted search history, and default standalone window presentation and activation.

### Modified Capabilities
<!-- None: no existing capability specs define main downloads panel confirmations, task-list filtering, or default panel window presentation. -->

## Impact

- Settings & Options UI: `src/common/settings.ts`, `src/options/options.pug`, `src/_locales/*/messages.cson` (with English + fallback keys).
- Downloads Panel UI & Logic: `src/panel/panel.pug`, `src/panel/panel.ts`, `src/panel/panel.styl`, `src/common/theme/dark.styl`, plus a unit-testable helper module for keyword filtering and filter history management.
- Standalone Window Management: `src/background/open-window.ts`, `src/background/init.ts`, `src/common/base.ts`, `src/panel/panel.ts`.
- Automated Tests: new unit/integration tests under `tests/unit/` covering keyword filter matching, history persistence/deduplication/eviction, confirmation bypass settings, and standalone panel window sizing/activation.
