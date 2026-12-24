# Design

## Context

- `getURLMatchingKey` removes the fragment and tidies `%` encoding. It does not collapse repeated suffixes.
- `sanitizeCandidateUrls` (`task.ts`), `editDataAdmitted` (`task.ts`), and `monitor.ts` currently rewrite the incoming URL before download and task creation when the option is on. That changes the URL fetched from the server and stored for pause/resume.
- History rows store `urlKey` and, optionally, `finalUrlKey`, both raw. Lookups go through the `[urlKey,status]` and `[finalUrlKey,status]` indexes (DB v2). Restored tasks keep their stored URLs.
- Result: exact equality compares a normalized incoming key with an un-normalized stored key, and the task no longer downloads from or resumes with the original incoming URL.

## Goals / Non-Goals

**Goals:** In both modes (ON and OFF), always use and store the original incoming URL for downloading and task pause/resume. ON means normalized keys on both sides for duplicate admission. OFF means raw keys on both sides. Toggling takes effect at once for all existing data.

**Non-Goals:** rewriting incoming or stored task URLs or history `url`/`urlKey`/`finalUrl`/`finalUrlKey`; collapsing segments that are not identical or not at the end, or `&` parameters; changing link restore.

## Decisions

1. **Pure collapse helper.** Split `collapseRepeatedQuerySuffixes(url) → { url, removedRepeats }` out of `RepeatedQueryUrlSanitizer`. Key computation uses the pure helper, so matching is silent.

2. **Two keys per row.** Keep the exact `urlKey`/`finalUrlKey`. Add `normalizedUrlKey` (always set) and `normalizedFinalUrlKey` (set when a distinct final URL exists), with indexes `by_normalizedUrlKey_status` and `by_normalizedFinalUrlKey_status`.
   - *Alternative (rejected):* overwrite `urlKey` with the normalized value. Turning the option OFF would then require re-keying every row; otherwise OFF would silently keep normalizing stored data.
   - New rows always store the raw incoming URL in `url`/`urlKey`, even when ON, so the two keys differ whenever the incoming URL contained repeated query suffixes.

3. **Key function options.** `getURLMatchingKey(url, { normalizeRepeatedQuery?: boolean })` and `getTaskURLMatchingKeys(data, opts)`. The default is `false`, so existing callers and tests keep their exact behavior.

4. **Guard mode is injected.** The `DuplicateUrlGuard` constructor takes an optional `options.normalizeRepeatedQuery: () => boolean`, defaulting to false. The flag applies to candidate keys, transient snapshot keys, and in-flight keys, and is passed to `findBlockingStatus(keys, { normalized })`. `Task` wires it to `S.normalizeRepeatedQueryUrls !== false`. `findBlockingHistoryStatus` and `hasDownloaded` choose the normalized indexes when `normalized` is set, and the exact indexes otherwise.

5. **Original incoming URL field in both queue and history DB.**
   - **Current queue (`TaskData`):** use the existing `TaskData.submittedUrl` field (defaulted to `dataRW.url` in `Task.create` and persisted with the task) as the dedicated, un-normalized field for the original incoming URL. Stop rewriting `url` and `submittedUrl` in `Task.admitTasks`, `Task.isDuplicateUrl`, `Task.editDataAdmitted` (`src/background/task.ts`), and `src/background/monitor.ts`. `TaskData.url` initializes to that same original incoming URL so `MultithreadedTask.createConnection` uses the exact incoming URL for the download request (and pause/resume). If a server redirect updates `url` to `info.finalURL`, `submittedUrl` stays untouched as the original incoming URL.
   - **History DB (`DownloadHistoryEntry`):** `url` is already populated strictly from `data.submittedUrl ?? data.url` (with redirects stored separately in `finalUrl`/`finalUrlKey`). With ingress rewriting removed, history rows always persist the original incoming URL in `url` and its raw key in `urlKey`, alongside the new `normalizedUrlKey` (and `normalizedFinalUrlKey` when a distinct `finalUrl` exists).

6. **v3 upgrade backfill.** In `onupgradeneeded`, create the two indexes, then walk the store with a cursor in the version-change transaction and fill in the normalized fields from `url`/`finalUrl`, falling back to `urlKey`/`finalUrlKey`. Writers (`toStoredRecord`, `buildRecordFromTask`, the task-sync URL patch, the CSV import builder) always write both keys, whatever the option is set to.

## Risks / Trade-offs

- [Upgrade is slow on large histories] → A single cursor pass that runs once. A unit test covers a seeded multi-row database.
- [Upgrade aborts] → IndexedDB rolls back to v2, and exact matching keeps working. The failure surfaces through the existing `openDatabase` rejection logging.
- [False positive between resources that really differ] → The same trade-off the submitted-URL sanitizer made, except downloads themselves now always receive the exact incoming URL. Turning the option OFF gives exact matching.

## Migration Plan

- Bump `DOWNLOAD_HISTORY_DB_VERSION` from 2 to 3. The upgrade only adds things.
- An older build can't open a v3 database (VersionError). This matches the existing history-bump policy, and the CHANGELOG will note it.
