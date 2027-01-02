# Tasks

## 1. Pipeline and batch lookups in `DownloadHistoryStore`

- [x] 1.1 Pipeline `hasDownloaded` primary and final composite-index `getKey` requests concurrently with `Promise.all` inside one `readonly` transaction in `src/background/download-history.ts`, and verify existing `hasDownloaded` unit tests in `tests/unit/download-history.test.ts` pass.
- [x] 1.2 Pipeline `findBlockingHistoryMatches` composite-index probes across `BLOCKING_HISTORY_STATUSES`, `lookupKeys`, and raw/normalized indexes using `Promise.all` inside one `readonly` transaction (preserving canonical status ordering, `downloadedKeys`, and `excludeId` handling), and verify existing `findBlockingHistoryMatches` unit tests pass.
- [x] 1.3 Add `findBlockingHistoryMatchesBatch(urlKeyGroups, options)` to `DownloadHistoryStore` (one `flushPendingWrites()`, one `readonly` transaction, deduplicated union of keys across groups, per-group result mapping) and add unit tests in `tests/unit/download-history.test.ts` covering deduplication, repeated/redirected URLs, `excludeId`, raw vs. normalized mode, and failed-only rows.

## 2. Wire batch lookup into `DuplicateUrlGuard`

- [x] 2.1 Add optional `findBlockingMatchesBatch` to `PersistentHistorySource` in `src/common/url-admission.ts` and update `DuplicateUrlGuard.admitBatch` to reserve keys synchronously, issue one batched lookup when supported (falling back to per-item `findBlockingMatches` otherwise), and report/degrade cleanly on batch errors.
- [x] 2.2 Wire `findBlockingMatchesBatch` to `DownloadHistory.findBlockingHistoryMatchesBatch` in `src/background/task.ts`.
- [x] 2.3 Add unit tests in `tests/unit/url-admission.test.ts` verifying single batch-lookup invocation, fallback when batch lookup is omitted, `excludeHistoryId` propagation, and batch error degradation; verify `npm run typecheck && npm run lint && npm test` pass.

## 3. Verification

- [x] 3.1 Run full repo checks (`npm run typecheck`, `npm run lint`, `npm test`) and confirm all history and admission unit/integration tests pass with zero regressions.

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied.
- Verify the archived result.
