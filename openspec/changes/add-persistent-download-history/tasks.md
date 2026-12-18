# Tasks

## 1. Persistent `download_history` IndexedDB Store & CSV Engine

- [ ] 1.1 Create `src/common/download-history.ts` with shared `DownloadHistoryStatus`, `DownloadHistoryEntry`, query/filter types (`status`, `source`, `duplicates`, `search`), canonical deduplication helper, and RFC 4180 CSV serialize/parse helpers supporting `url`, `filename`, `status`, `totalSize`, `createdDate`, `updatedDate`, `completedDate`, `referrer`, `imported`, and `importDate` columns; verify with unit tests covering deduplication, quoted CSV fields, minimal URL-only CSVs, and invalid URL rejection.
- [ ] 1.2 Create `src/background/download-history.ts` managing the dedicated `download_history` IndexedDB store (`keyPath: 'id', autoIncrement: true`) with lean secondary indexes (`by_urlKey_status`, `by_urlKey`, `by_host`, `by_status`, `by_updatedDate`, `by_imported`), O(log N) `hasDownloaded(urlKey)` lookup, record insert/update/query/delete/clear, and idempotent CSV import (`imported: true`, `importDate`); verify with unit tests covering multi-row per-URL retention, `by_urlKey_status` lookups, filtering/deduplication, and repeat CSV import deduplication.

## 2. Task Lifecycle Sync, Admission Rules & History Override

- [ ] 2.1 Add `historyId?: number` and `historyOverridden?: boolean` to `src/common/task-data.ts`, and wire `Task` in `src/background/task.ts` to create/update each task's own `download_history` row on creation, state/metadata updates, and removal (preserving `completed`/`failed` rows and marking removed incomplete tasks `failed`), plus startup seeding of existing tasks lacking `historyId` before startup cleanup runs; verify with unit tests for task lifecycle transitions, clearing/removal preservation, and startup seeding.
- [ ] 2.2 Update `Task.admitTasks`, `Task.createAdmitted`, and `Task.createAdmittedBatch` in `src/background/task.ts` to block active/queued/saving/paused tasks and `downloaded` history entries, allow re-adding URLs that only have `failed` task(s) (creating a new task while leaving existing failed rows intact), support `{ ignoreHistory?: boolean }` with concurrent URL reservation before async lookups, and emit a clear Firefox override notification (without URL text) when overridden URLs matched history; verify with unit tests covering cleared completed URLs, failed-URL re-adds, concurrent races, and override notifications.
- [ ] 2.3 Wire history RPC endpoints (`queryDownloadHistory`, `deleteDownloadHistoryItems`, `clearDownloadHistory`, `importDownloadHistoryCsv`) and `ignoreHistory` forwarding through `src/background/background.ts` and `src/background/init.ts`; verify with typecheck and background RPC unit tests.

## 3. Non-Persistent Override Controls (Dialog Checkbox & Webpage `Option+Shift+Click`)

- [ ] 3.1 Add the per-submission "Ignore download history" checkbox to `src/dialog/task-form.pug`, `src/dialog/task-form.ts`, `src/dialog/create.ts`, and `src/dialog/edit.ts` (hidden when editing existing tasks, always unchecked on open unless pre-armed via `ignoreHistory=1`, never saved in settings or `localStorage`, and with no hidden modifier-key overrides in dialogs or `src/background/webpage-menu.ts`); verify with unit tests confirming default unchecked state, submission forwarding, and reset on reopen.
- [ ] 3.2 Update `src/content/option-click-download.ts` and `src/background/option-click-download.ts` to handle `Option+Shift+Click` (`altKey && shiftKey`): in `plainClickDownload` mode trigger a direct download with `ignoreHistory: true` and show a distinct override toast (`task-created-history-override`) alongside the Firefox notification; in `optionClickDownload`-only mode open `edit.html` with `ignoreHistory=1`; verify with unit tests for both click modes and toast outcomes.

## 4. History UI Page, Panel Toolbar Entry & Localization

- [ ] 4.1 Add the History page assets (`src/history/history.pug`, `src/history/history.styl`, `src/history/history.ts`) with search (URL/host/filename), `status` filter, `imported` filter, duplicate-URL filter (`all`, `deduplicated`, `duplicates`), individual/filtered/all delete actions (with confirmation), CSV export of the currently filtered rows, and CSV import with summary reporting (imported, skipped duplicates, invalid); verify with UI/controller tests covering filter combinations, filtered CSV export, and CSV import summaries.
- [ ] 4.2 Add the History toolbar button to `src/panel/panel.pug` and `src/panel/panel.ts` (opening or focusing `/history/history.html`) and add localization messages across `src/_locales/*/messages.cson` (override checkbox, override notification/toast, History UI labels, filters, and CSV import/export status); verify with `npm run build` that `dist/history/history.html` and locale bundles compile cleanly.

## 5. End-to-End Integration Verification

- [ ] 5.1 Run full quality checks (`npm run typecheck`, `npm run lint`, `npm test`, and `npm run test:build`) and verify all existing and new tests pass with zero regressions.
