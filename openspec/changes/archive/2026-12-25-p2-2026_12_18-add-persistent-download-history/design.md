# Design

> **Status clarification:** This archived design describes the earlier history implementation. The later `2026-12-25-p2-2026-12-23-match-repeated-query-variants-as-duplicates` and `2026-12-25-p2-2026-12-25-remove-ingress-query-sanitization` changes supersede its matching-key details. Derive raw and normalized keys separately; preserve the original submitted URL and unnormalized effective final URL for download/retry and history. The historical phrase “Normalize url” below means derive a key, not rewrite the URL. Current requirements live in `openspec/specs/download-url-admission/spec.md` and `openspec/specs/download-history/spec.md`.

## Context

The manager persists live tasks in the `tasks` IndexedDB database (`SimpleStorage.create('tasks')` in `src/background/task.ts`), keyed by numeric `taskId`. Every retained row in `tasks` is loaded into `Task.list` during startup initialization and rendered in the panel UI; `tasks` already drives the download queue via `state: 'queued'` and `queueOrder`. Duplicate admission (`Task.admitTasks`) currently builds a `Set` of normalized URL keys from `Task.list` across all states, which both forgets completed URLs once cleared or removed on startup and rejects re-adding URLs whose only existing task is `failed`. `src/manifest.cson` already grants `unlimitedStorage`.

See [proposal.md](proposal.md) for motivation and scope.

## Goals / Non-Goals

**Goals:**
- Persist download history in a dedicated IndexedDB store (`download_history`) independent of `tasks` so completed downloads remain detectable after clearing or startup cleanup.
- Preserve per-attempt history rows (e.g., failed attempt followed by successful retry, or repeated override downloads) without overwriting earlier events.
- Allow re-adding URLs that only have `failed` task(s) in `tasks` (creating a new task while leaving the old failed row intact).
- Provide explicit, non-persistent history override controls (dialog checkbox and webpage `Option+Shift+Click`) with clear override notifications.
- Provide a dedicated History UI (`/history/history.html`) for fast search, status/source/duplicate filtering, deletion, and filtered CSV export/import.

**Non-Goals:**
- Creating a separate `download_queue` store (`tasks` already manages the active download queue).
- Adding a persistent global setting to disable download history detection.
- Adding hidden modifier-key overrides to dialogs or webpage context menus.
- Building a tokenized `multiEntry` `searchTokens` index in v1 (deferred as an optional schema v2 enhancement if real-world histories exceed 50k–100k rows and substring cursor scans become slow).

## Decisions

### 1. Dedicated `download_history` IndexedDB store with auto-incrementing `id` and lean indexes

Open a dedicated IndexedDB database `download_history` (version 1) with an object store `entries` (`keyPath: 'id', autoIncrement: true`), rather than merging history into `tasks` or using `urlKey` as the primary key.

- **Record shape**:
  - `id: number` (auto-increment PK)
  - `urlKey: string` (`getURLMatchingKey(submittedUrl ?? url)`)
  - `url: string` (submitted URL)
  - `host: string` (lowercased hostname derived from `urlKey`)
  - `filename: string`
  - `status: 'downloaded' | 'queued' | 'downloading' | 'paused' | 'failed'`
  - `totalSize: number | null`
  - `createdDate: string` (ISO-8601)
  - `updatedDate: string` (ISO-8601)
  - `completedDate: string | null` (ISO-8601)
  - `referrer: string | null`
  - `imported: boolean`
  - `importDate: string | null` (ISO-8601)
- **Indexes (v1 lean set)**:
  - `by_urlKey_status` on `['urlKey', 'status']` — O(log N) check for `[urlKey, 'downloaded']` during admission without full-table scanning.
  - `by_urlKey` on `'urlKey'` — fast grouping and duplicate-URL detection.
  - `by_host` on `'host'` — O(log N) domain prefix/exact queries.
  - `by_status` on `'status'` — status filtering (`downloaded`, `failed`, etc.).
  - `by_updatedDate` on `'updatedDate'` — newest-first History UI listing and paged cursor scans.
  - `by_imported` on `'imported'` — filtering imported vs. native records.
- **Why not `urlKey` as PK?** A URL can legitimately have multiple events (e.g., a failed attempt followed by a successful retry, or two override downloads). Auto-incrementing `id` preserves the full audit trail and ensures a later failed override cannot overwrite an earlier `downloaded` record.
- **Why lean indexes instead of `searchTokens` (`multiEntry`) in v1?** Each `multiEntry` token creates a separate SQLite B-tree row (~60–100 B/token), adding 1.5x–4x storage overhead and 3x–30x slower bulk CSV imports, while still missing mid-word substrings. Lean indexes (~1.5 KB/row) give O(log N) admission, domain, and URL-prefix queries, while newest-first cursor scans on `by_updatedDate` handle arbitrary filename/path substring searches within tens of milliseconds at 10k rows.

### 2. Task-to-history lifecycle binding and startup seeding

- Add optional `historyId?: number` to `TaskData`.
- Map `TaskData.state` to history status: `'completed'` -> `'downloaded'`, `'saving'` -> `'downloading'`, and `'queued' | 'downloading' | 'paused' | 'failed'` directly.
- When `Task.create` creates a new task (not restored from storage), insert a `download_history` row (`imported: false, importDate: null`) and store its returned `id` in `data.historyId`.
- Whenever `Task.applyUpdate` updates `state`, `filename`, `totalSize`, `completedDate`, or `submittedUrl` (via URL edit), asynchronously update only the task's own `historyId` row in `download_history`.
- When `Task.remove()` runs:
  - If the task is `completed` or `failed`, leave its `download_history` row untouched.
  - If the task is still incomplete (`queued`, `downloading`, `saving`, or `paused`), update its `historyId` row to `status: 'failed'` and bump `updatedDate` so removed incomplete tasks do not remain stuck in active states in the History UI.
- **Upgrade seeding**: During `Task.initialization`, after restoring each existing task and **before** `removeCompletedTasksOnStart` / `removeFailedTasksOnStart` executes, if `data.historyId` is absent and `getURLMatchingKey(data.submittedUrl ?? data.url)` is valid, insert a history row (preserving `creationDate` / `completedDate` and current mapped status) and persist `historyId` on the task.

### 3. Admission rules and explicit history override

- Extend `Task.admitTasks(dataList, options?: { ignoreHistory?: boolean })` and `TaskCreationResult`:
  - `created` result includes optional `historyOverridden?: boolean` (`{ outcome: 'created'; taskId: number; historyOverridden?: boolean }`).
- Admission decision per item (`key = getURLMatchingKey(data.submittedUrl ?? data.url)`):
  1. Check `activeKeys` (tasks in `Task.list` whose state is `'downloading' | 'saving' | 'queued' | 'paused'`) and `urlReservations`. If matched -> `{ outcome: 'duplicate' }` (even when `ignoreHistory` is true).
  2. Check whether `key` is already downloaded via `await DownloadHistory.hasDownloaded(key)` (`by_urlKey_status.getKey([key, 'downloaded'])`), falling back to `completed` tasks in `Task.list` only if `download_history` IndexedDB storage is unavailable.
  3. If matched and `!options?.ignoreHistory` -> `{ outcome: 'duplicate' }`.
  4. If matched and `options?.ignoreHistory` -> proceed to reserve & create task, returning `{ outcome: 'created', taskId, historyOverridden: true }`.
  5. Otherwise (new URL, or URL whose only retained tasks are `failed` and not `downloaded` in history) -> reserve & create a new task without removing existing `failed` tasks.
- **Notifications (`Task.createAdmittedBatch`)**:
  - Keep the existing single duplicate-count notification when any items are skipped.
  - When `overriddenCount > 0`, issue one clear Firefox notification (`browser.notifications.create`) stating that `N` URL(s) were in download history and were added again via history override (omitting raw URL text, consistent with `duplicateUrlsSkipped`).
  - For `option-click-download`, return `'task-created-history-override'` when `historyOverridden` is true so the content script displays a distinct override toast in addition to the Firefox notification.

### 4. Non-persistent override UI and `Option+Shift+Click`

- **Task form (`src/dialog/task-form.pug` / `src/dialog/task-form.ts`)**:
  - Add a checkbox `[data-ignore-history]` ("Ignore download history") shown for add/create/monitor submissions (hidden when editing an existing task in `edit.ts` / `edit-modal.ts`).
  - Never persist this checkbox in `Settings` or `localStorage`; always initialize it unchecked unless explicitly pre-armed via URL query parameter (`ignoreHistory=1`).
  - Pass `{ ignoreHistory }` through `createTasks` RPC to `Task.createAdmittedBatch`.
- **Webpage click (`src/content/option-click-download.ts` / `src/background/option-click-download.ts`)**:
  - Allow `event.altKey && event.shiftKey` (still rejecting `ctrlKey` / `metaKey`).
  - When `plainClickDownload` is enabled: `Option+Shift+Click` sends `{ type: 'option-click-download', action: 'download', url, ignoreHistory: true }`, triggering direct download with history override, Firefox notification, and override toast.
  - When `plainClickDownload` is disabled and `optionClickDownload` is enabled: `Option+Shift+Click` sends `{ action: 'options', url, ignoreHistory: true }`, opening `edit.html?url=...&ignoreHistory=1` with the override checkbox pre-checked.
- **Context menu (`src/background/webpage-menu.ts`)**:
  - Keep standard actions without hidden modifier-key overrides; users who want to override from a context menu use *Download with options...* and check the dialog box.

### 5. History UI and CSV Export / Import

- Add a toolbar button (`#open-history`) in `src/panel/panel.pug` / `src/panel/panel.ts` that opens `/history/history.html` in a tab (reusing an existing History tab if already open).
- Expose background RPC methods (`backgroundRemote`) for history operations: `queryDownloadHistory`, `deleteDownloadHistoryItems`, `clearDownloadHistory`, `importDownloadHistoryCsv` (keeping IndexedDB access centralized in the background context so `Task` and History UI stay consistent).
- **Filtering & deduplication**:
  - Search input matches `url`, `host`, or `filename` (case-insensitive; uses `by_host` / `by_urlKey` fast paths when applicable, otherwise newest-first `by_updatedDate` scan).
  - Dropdown filters for `status`, `imported` (`all` / `native` / `imported`), and `duplicates`:
    - `all`: show every matching row.
    - `deduplicated`: collapse rows sharing a `urlKey` to one canonical row (preferring the latest `downloaded` row, else the latest `updatedDate`).
    - `duplicates`: show only rows whose `urlKey` occurs more than once in history.
- **CSV Export**:
  - Serialize the **currently filtered rows** (after applying search, status, source, and duplicate filters) to RFC 4180 CSV with columns: `url,filename,status,totalSize,createdDate,updatedDate,completedDate,referrer,imported,importDate`.
  - Include UTF-8 BOM or standard UTF-8 download via `Blob` + object URL anchor download (`download-history-YYYY-MM-DD.csv`).
- **CSV Import**:
  - Parse RFC 4180 CSV (supporting quoted fields, embedded commas/newlines, BOM stripping, case-insensitive headers).
  - Require at least `url`; accept full exported headers or minimal URL-only CSVs.
  - Normalize `url` with `getURLMatchingKey`; skip non-HTTP(S) or malformed rows (`invalidCount`).
  - Default missing/unrecognized `status` to `'downloaded'` (accepting `downloaded`, `queued`, `downloading`, `paused`, `failed`; also mapping `completed` -> `downloaded`).
  - Set `imported = true` and `importDate = importTimestamp` on every inserted row.
  - Deduplicate against existing `by_urlKey` rows: if an existing row has the same `(urlKey, status, completedDate)` (or same `(urlKey, status)` when `completedDate` is empty), skip it (`skippedCount`) so re-importing the same CSV is idempotent.

## Risks / Trade-offs

- **IndexedDB unavailability in restricted profiles**: Just like `Task.storage`, IndexedDB may be unavailable if storage access is disabled. Catch initialization errors gracefully so download creation falls back to in-memory `Task.list` checks rather than blocking all downloads.
- **Large history substring search latency**: Without `searchTokens`, searching a rare mid-word substring across 100k+ rows performs a cursor scan. Mitigation: paginate rendering (e.g., 100 rows per page), debounce search input, and keep a clean schema v2 migration path to add capped `searchTokens` later if needed.
- **Concurrent admission race**: `Task.admitTasks` performs an async IndexedDB lookup (`hasDownloaded`) before `Task.create`. Mitigation: reserve `key` in `Task.urlReservations` synchronously **before** the first `await` (or before checking `hasDownloaded`) and release it in `finally`, preserving the concurrency guarantee that simultaneous submissions of the same URL create at most one task.
- **History UI vs. active tasks deletion**: Deleting a `downloaded` row from `download_history` while a `completed` task row is still in `Task.list` could still be blocked if admission checks `Task.list` for `completed` tasks. Mitigation: rely on `download_history` as the source of truth for `downloaded` admission (seeded on startup and written on completion), and check `Task.list` only for active/in-progress/paused states (`downloading`, `saving`, `queued`, `paused`). That way deleting a `downloaded` row from the History UI immediately makes the URL eligible again even if the old completed task row is still visible in the panel.
