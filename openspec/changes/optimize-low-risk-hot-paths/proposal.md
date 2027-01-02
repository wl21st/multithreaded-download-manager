# Proposal

## Why

Three low-risk, high-ROI performance inefficiencies sit on everyday hot paths: the global XHR `onBeforeSendHeaders` listener scans every request's headers even when no download connection is initializing, the downloads panel runs four independent startup IPC calls sequentially on every open, and `DownloadHistoryStore.query()` performs a redundant IndexedDB key-cursor scan when `duplicates === 'duplicates'` even though `store.getAll()` already loads all rows. Fixing these three items delivers immediate overhead and latency reductions with minimal code and near-zero regression risk.

## What Changes

- **Early return in global XHR `onBeforeSendHeaders` (`src/background/connection.ts`)**: return `{}` immediately when `connectionInitIdMap.size === 0` so unrelated browser XHRs bypass header scanning whenever no new download connection is starting.
- **Parallelize panel startup IPC (`src/panel/panel.ts`)**: run `backgroundRemote.getHelperStatus()`, `backgroundRemote.isStorageAvailable()`, `backgroundRemote.isConnectionAPIAvailable()`, and `remoteSettings.get('firefox75WarningDismissed')` concurrently with `Promise.all(...)` instead of sequentially.
- **Eliminate redundant `computeUrlCounts` cursor scan (`src/background/download-history.ts`)**: when `duplicates === 'duplicates'`, compute URL counts directly in memory from the `raw` rows returned by `store.getAll()` instead of issuing a separate `by_urlKey` key cursor scan, and remove the now-unused `computeUrlCounts` helper.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. All three optimizations preserve existing external behavior and documented requirements. This change sets `skip_specs: true` in `.openspec.yaml`.

## Impact

- `src/background/connection.ts`
- `src/panel/panel.ts`
- `src/background/download-history.ts`
- No dependency, manifest, or schema changes
- Existing unit/integration tests for connection headers, panel startup, and download history queries remain valid
