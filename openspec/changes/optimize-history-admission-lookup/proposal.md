# Proposal

## Why

Persistent download history admission checks currently execute IndexedDB index lookups sequentially inside a nested loop (`4` blocking statuses × `lookupKeys.length` × `2` indexes = up to 8 serial awaits per URL key on a miss, or 16 for redirected URLs), and `DuplicateUrlGuard.admitBatch` triggers a separate `flushPendingWrites()` and readonly transaction for every entry in a batch. On misses and multi-URL submissions, serial IPC round-trips and repeated transactions dominate lookup latency.

## What Changes

- **Pipeline composite index lookups in `DownloadHistoryStore`**: Issue exact-key requests (`getKey` / `getAllKeys` when `excludeId` is set) concurrently with `Promise.all` inside a single `readonly` transaction in `findBlockingHistoryMatches` and `hasDownloaded`, instead of awaiting them sequentially inside nested loops.
- **Add single-lookup miss / batch admission support**:
  - Support a single-key-range miss check (or deduplicated per-key blocking-status lookup) so misses do not trigger redundant sequential status probes.
  - Add a batch lookup path on `DownloadHistoryStore` (e.g., `findBlockingHistoryMatchesBatch`) that runs **one** `flushPendingWrites()`, opens **one** `readonly` transaction for all unique normalized/raw keys across a batch, and maps matching blocking statuses back to each entry.
  - Update `DuplicateUrlGuard.admitBatch` to batch persistent history lookups via the optional batch method when available, falling back to per-item `findBlockingMatches` for simpler adapters.
- **No schema migration or key format change**: Existing IndexedDB v3 object store and composite indexes (`by_urlKey_status`, `by_finalUrlKey_status`, `by_normalizedUrlKey_status`, `by_normalizedFinalUrlKey_status`) remain unchanged.

## Capabilities

### New Capabilities

_(none)_

### Modified Capabilities

- `download-history`: Refine admission lookup execution to pipeline composite-index checks within a single readonly transaction and support deduplicated batch history lookup across multiple candidate URL sets.
- `download-url-admission`: Allow batch admission (`admitBatch`) to resolve persistent history blockers for all entries in a batch through a single batched lookup while preserving per-entry reason reporting, `excludeHistoryId`, and fallback on history errors.

## Impact

- `src/background/download-history.ts`: `hasDownloaded`, `findBlockingHistoryMatches`, new batch lookup method.
- `src/common/url-admission.ts`: Optional batch method on `PersistentHistorySource`, `DuplicateUrlGuard.admitBatch` batching logic.
- `src/background/task.ts`: Wire the batch lookup method into the `DuplicateUrlGuard` history adapter.
- `tests/unit/download-history.test.ts` and `tests/unit/url-admission.test.ts`: Unit tests verifying pipelined/single-transaction lookups, batch deduplication, `excludeId` handling, error fallback, and exact-match parity for raw and normalized modes.
- No changes to IndexedDB version, stored URLs, CSV import/export, or History UI search.
