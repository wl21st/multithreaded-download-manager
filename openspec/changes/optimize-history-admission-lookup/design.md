# Design

## Context

See `proposal.md` for motivation. In `src/background/download-history.ts`, `findBlockingHistoryMatches` runs `await idbRequest(index.getKey([key, status]))` inside three nested loops (`status` × `lookupKeys` × `indexes`) and `hasDownloaded` awaits primary then final sequentially. `DuplicateUrlGuard.admitBatch` (`src/common/url-admission.ts`) calls `this.evaluate` per item in `Promise.all`, causing N separate `flushPendingWrites()` calls and N separate `readonly` transactions.

Existing IndexedDB v3 indexes on `download_history`:
- `by_urlKey_status`: `['urlKey', 'status']`
- `by_finalUrlKey_status`: `['finalUrlKey', 'status']`
- `by_normalizedUrlKey_status`: `['normalizedUrlKey', 'status']`
- `by_normalizedFinalUrlKey_status`: `['normalizedFinalUrlKey', 'status']`
- `by_urlKey`: `'urlKey'` (raw submitted URL only)

## Goals / Non-Goals

**Goals:**
- Collapse serial IDB awaits in `findBlockingHistoryMatches` and `hasDownloaded` into concurrent requests within a single `readonly` transaction.
- Deduplicate and batch persistent history lookups across all items in `DuplicateUrlGuard.admitBatch` into one `flushPendingWrites()` + one `readonly` transaction.
- Preserve exact-match semantics, canonical `statuses` ordering, `downloadedKeys` filtering, `excludeId` behavior, raw vs. normalized mode, and error handling.

**Non-Goals:**
- Changing the IndexedDB schema version, object store layout, or key format (e.g., splitting `host` + path or hashing URLs).
- Adding an in-memory cache or Bloom filter (deferred unless profiling shows pipelined batch IDB lookups are still too slow).
- Changing History UI search (`matchesHistorySearch` / `query`).

## Decisions

### 1. Pipeline exact-key requests with `Promise.all` inside one `readonly` transaction
- **Choice**: In `findBlockingHistoryMatches`, build the list of `(key, status, index)` probes and execute them with `Promise.all(...)` inside a single `readonly` transaction, then aggregate `matchedStatuses` in `BLOCKING_HISTORY_STATUSES` order and `downloadedKeys` in `lookupKeys` order. Do the same for primary + final in `hasDownloaded`.
- **Rationale**: In IndexedDB, requests queued synchronously within the same transaction execute back-to-back without yielding to JS microtasks between every probe. Zero schema change, works identically for both raw and normalized index pairs.
- **Alternative considered**: Pre-check `by_urlKey` first to short-circuit misses in 1 lookup. Rejected because `by_urlKey` only covers raw submitted URLs; it cannot prove a miss for `finalUrlKey`, `normalizedUrlKey`, or `normalizedFinalUrlKey` without adding 3 new indexes and a DB migration.

### 2. Optional `findBlockingMatchesBatch` on `PersistentHistorySource`
- **Choice**: Add an optional method:
  ```ts
  findBlockingMatchesBatch?(
    keyGroups: readonly (readonly string[])[],
    options?: HistoryLookupOptions,
  ): Promise<BlockingHistoryMatches[]>
  ```
  `DownloadHistoryStore.findBlockingHistoryMatchesBatch` flushes pending writes once, deduplicates the union of all keys across `keyGroups`, runs pipelined `Promise.all` lookups for each unique `(key, status, index)` inside one `readonly` transaction, and maps the results back to each entry's key group.
- **Rationale**: Keeps `PersistentHistorySource` backwards-compatible for existing test doubles and callers that only implement `findBlockingMatches`.
- **Alternative considered**: Changing `findBlockingMatches` signature or keeping per-item transactions. Changing the existing signature is unnecessary churn; keeping per-item transactions leaves N× transaction and `flushPendingWrites()` overhead for multi-URL batches.

### 3. Single batch lookup in `DuplicateUrlGuard.admitBatch`
- **Choice**: After synchronously reserving in-flight keys for every item in `admitBatch`, if `this.historySource.findBlockingMatchesBatch` exists and there are non-empty key groups, invoke it once for all items (sharing the batch's `normalized` and optional `excludeHistoryId`). Otherwise fall back to per-item `findBlockingMatches`. On rejection, invoke `onHistoryError` once and set `historyFailed = true` for every entry so live-task, in-flight, and `completedFallbackKeys` logic continues unchanged.
- **Rationale**: Preserves the synchronous reservation invariant before any `await` while eliminating redundant transactions.

## Risks / Trade-offs

- **Slightly more IDB requests on an early hit vs. sequential short-circuit**: On a hit for the very first `(downloaded, key[0], primary)` probe, pipelining still issues the other probes for that key inside the same transaction. On IndexedDB, queuing a handful of point lookups together in one `readonly` transaction is still cheaper than serializing round-trips on misses (the common case).
- **Large batch memory/request count**: If a single `admitBatch` call contains thousands of unique URLs, queuing all `(key, status, index)` requests at once could create a large transaction batch. Mitigation: this is straightforward to chunk inside `findBlockingHistoryMatchesBatch` if ever needed; typical batches are tens to hundreds of links.
- **No `excludeId` fast-path**: When `excludeId` is set, requests still use `index.getAllKeys([key, status])`, just executed concurrently via `Promise.all`.

## Migration Plan

No IndexedDB migration required; existing v3 databases and indexes work as-is. Rollback is a straightforward revert of the three source files.
