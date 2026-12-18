# Proposal

## Why

Duplicate URL admission currently checks only tasks still retained in the panel, so completed downloads are forgotten as soon as tasks are cleared or removed on startup, while existing `failed` tasks block users from adding the same URL again. Users need persistent duplicate detection for completed downloads, unrestricted re-adding of failed URLs, an explicit per-action way to override history with clear feedback, and a lightweight History UI to inspect, filter, delete, export, and import download history.

## What Changes

- Add a dedicated `download_history` IndexedDB object store (separate from the existing `tasks` store) keyed by an auto-incrementing `id` with lean secondary indexes (`by_urlKey_status`, `by_urlKey`, `by_host`, `by_status`, `by_updatedDate`, `by_imported`), preserving per-attempt history rows (`downloaded`, `queued`, `downloading`, `paused`, `failed`) across task removals and browser restarts.
- Seed existing tasks into `download_history` during startup initialization before startup cleanup runs so previously completed tasks remain recognized after upgrade.
- Update URL admission (`Task.admitTasks`) to:
  - Block URLs that have an active, queued, saving, or paused task in `tasks`, or a `downloaded` record in `download_history`.
  - Allow adding a URL when only `failed` task(s) exist in `tasks` (and no `downloaded` history record exists), creating a new task while leaving the old failed row intact.
  - Support a per-submission `ignoreHistory` override that bypasses `downloaded` history checks (while still blocking active/paused/queued/saving tasks) and emits a clear notification confirming the URL was in history and an override download was started.
- Expose history override through explicit, non-persistent controls (no global toggle setting):
  - Add an **"Ignore download history"** checkbox in the Add / Create / Monitor task form that always defaults to unchecked when opened.
  - Support **`Option+Shift+Click`** on webpage links (`plainClickDownload` triggers a direct download ignoring history with override toast and notification; `optionClickDownload`-only opens the options dialog with the override checkbox pre-checked).
  - Do not add hidden modifier-key overrides to dialogs or webpage context menus.
- Add a dedicated History page (`/history/history.html`) opened from the panel toolbar with:
  - Search across URL, host, and filename.
  - Filters for `status`, `imported` vs. native records, and duplicate-URL filtering (all rows, deduplicated per URL, or duplicate URLs only).
  - Single-item, filtered, and full deletion controls.
  - CSV export of the currently filtered view (enabling export of deduplicated records, failed items, search matches, or all records) and CSV import with `status`, `imported`, and `importDate` columns.

## Capabilities

### New Capabilities
- `download-history`: Durable IndexedDB storage of download attempts and completions across task cleanups, startup seeding, and a dedicated History UI supporting search, status/imported/duplicate filters, deletion, and filtered CSV export/import.

### Modified Capabilities
- `download-url-admission`: Extend duplicate URL detection to persistent `downloaded` history records after task removal or clearing, permit re-adding URLs whose only retained tasks are `failed` (creating a new task alongside the existing failed row), and add explicit per-submission history override (`Ignore download history` dialog checkbox and `Option+Shift+Click`) with clear override notification feedback.

## Impact

- **Background & data model**: New `src/background/download-history.ts` IndexedDB store and CSV helpers; updates to `src/common/task-data.ts`, `src/background/task.ts`, `src/background/background.ts`, `src/background/init.ts`, `src/background/monitor.ts`, `src/background/option-click-download.ts`, and `src/background/webpage-menu.ts`.
- **Content & dialogs**: `src/content/option-click-download.ts`, `src/dialog/task-form.pug`, `src/dialog/task-form.ts`, `src/dialog/create.ts`, `src/dialog/edit.ts`.
- **Panel, History UI & build**: New `src/history/` page assets, toolbar button in `src/panel/panel.pug` and `src/panel/panel.ts`, localization keys in `src/_locales/*/messages.cson`, and build entries in `build.js`.
- **Tests**: Unit and integration tests for `download_history` storage/indexes, updated URL admission and failed-URL re-add rules, override notifications, dialog/click overrides, and CSV export/import filtering.
