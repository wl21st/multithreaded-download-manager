# Design

## Context

See `proposal.md` for motivation and scope. Each optimization is isolated to a single function and preserves exact functional semantics.

## Goals / Non-Goals

**Goals:**
- Skip unnecessary header iteration across unrelated browser XHRs when `connectionInitIdMap` is empty.
- Reduce panel open latency by running four independent startup checks in parallel.
- Avoid a redundant full-index scan in `DownloadHistoryStore.query()` when `duplicates === 'duplicates'`.

**Non-Goals:**
- Caching `XTaskElement` DOM references or hoisting `context.fillStyle` in `panel.ts` (deferred lower-ROI follow-up).
- Batching startup IndexedDB task loads in `task.ts` (deferred).
- Changing `importCsv()` or `Logger` internals (deferred).

## Decisions

1. **Early return in `onBeforeSendHeaders` (`src/background/connection.ts:252-264`)**
   - Add `if (!connectionInitIdMap.size) return {}` at the top of the listener before iterating `details.requestHeaders!`.
   - Safe because `connectionInitIdMap` holds every in-flight connection awaiting its initial `onBeforeSendHeaders` event; when empty, no header can match `connectionHeader`.

2. **Parallel panel startup checks (`src/panel/panel.ts:768-777`)**
   - Replace the four serial `await` calls with:
     ```ts
     const [helperStatus, storageAvailable, connectionAvailable, warningDismissed] =
         await Promise.all([
             backgroundRemote.getHelperStatus(),
             backgroundRemote.isStorageAvailable(),
             backgroundRemote.isConnectionAPIAvailable(),
             remoteSettings.get('firefox75WarningDismissed'),
         ])
     ```
   - Apply the exact same `hidden = false` updates to the four banner elements once resolved.
   - *Alternative considered*: Showing each banner as its own promise resolves. Rejected to keep the diff minimal and avoid incremental layout shifts on popup open.

3. **In-memory `urlCounts` tally (`src/background/download-history.ts:487-495, 683-687`)**
   - Move `store.getAll()` before counting, map `raw` to `allEntries`, and when `duplicates === 'duplicates'`, populate `urlCounts` from `allEntries` (matching `String(entry.urlKey)` semantics of the old `byUrlKey` key cursor).
   - Remove the unused `computeUrlCounts` method so no dead code remains.

## Risks / Trade-offs

- **Risk**: `urlKey` counting discrepancy if a row had a non-string `urlKey` → **Mitigation**: Mirror the existing `String(row.urlKey)` key normalization when tallying.
- **Risk**: `Promise.all` rejecting if one startup check throws → **Mitigation**: Matches existing behavior (the current serial `async` IIFE has no per-call `try/catch`).
