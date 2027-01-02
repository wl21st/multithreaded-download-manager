# Tasks

## 1. Hot-Path Optimizations

- [ ] 1.1 Add an early `if (!connectionInitIdMap.size) return {}` guard to the `onBeforeSendHeaders` listener in `src/background/connection.ts`; verify with `npm run typecheck` and existing connection tests.
- [ ] 1.2 Batch the four panel startup IPC calls (`getHelperStatus`, `isStorageAvailable`, `isConnectionAPIAvailable`, `remoteSettings.get('firefox75WarningDismissed')`) with `Promise.all` in `src/panel/panel.ts`; verify with `npm run typecheck` and `npm run lint`.
- [ ] 1.3 In `src/background/download-history.ts`, compute `urlCounts` from the `raw` rows returned by `store.getAll()` when `duplicates === 'duplicates'` and remove the unused `computeUrlCounts` helper; verify duplicate-filter results remain identical via existing download history tests.

## 2. Verification

- [ ] 2.1 Run `npm run check` and confirm typecheck, lint, tests, and build all pass cleanly.
