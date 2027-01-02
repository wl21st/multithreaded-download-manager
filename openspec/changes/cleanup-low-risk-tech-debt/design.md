# Design

## Context

See `proposal.md` for motivation and scope. All changes are behavior-preserving internal refactors and cleanups across five existing files plus `eslint-suppressions.json`.

## Goals / Non-Goals

**Goals:**
- Keep filename fallback/repair/diagnostic behavior identical across `DirectFile` and Firefox `downloads` backends via a single shared helper.
- Keep `DownloadHistoryStore` record normalization consistent between creation and updates.
- Reduce `eslint-suppressions.json` counts for trivial false-`async` and floating `Audio.play()` cases without touching unrelated control flow.
- Fix the `progress.items` initial value/type mismatch and remove redundant array spreads.

**Non-Goals:**
- Changing retry counts, diagnostic JSON fields, error messages, or fallback naming rules.
- Splitting `multithreaded-task.ts` or changing its public/internal architecture.
- Upgrading TypeScript or ESLint dependencies.

## Decisions

1. **Shared filename fallback helper (`src/background/multithreaded-task.ts:1204-1320`)**
   - Extract `private async runWithFilenameFallback<T>(backend: string, execute: (candidate: string) => Promise<T>, options: { isRejection(error: unknown): boolean; onUnexpectedError?(error: unknown): never }): Promise<T>`.
   - Preserves exact behavior differences between the two callers:
     - `finalizeDirectFile` treats `isNativeHostError(error, 'FILENAME_INVALID') || isFilenameRejection(error)` as a rejection and rethrows unexpected errors directly.
     - `exportFile` treats `isFilenameRejection(error)` as a rejection and wraps unexpected errors in `new ReportedError(M.e_saveRetained)`.
   - Keeps both `stage: 'final-export'`, `backend` string (`direct-disk/${platformOS}` vs `firefox-downloads/${platformOS}`), `attempted` cap of 3, and identical diagnostic JSON.

2. **Shared history record normalization helper (`src/background/download-history.ts:42-66, 471-484`)**
   - Extract `normalizeStoredRecord(record: Omit<StoredHistoryEntry, 'id'>)` (or mutate/return a normalized `Omit<StoredHistoryEntry, 'id'>` / `StoredHistoryEntry` preserving optional `id`).
   - Reused by both `toStoredRecord` and `updateEntry`.

3. **Targeted promise-lint cleanup**
   - `src/background/monitor.ts`: drop `async` from `browser.runtime.onConnect.addListener(port => ...)` and `portListeners.set(portName, port => ...)` since neither uses `await`.
   - `src/background/task.ts`: drop `async` from `static syncInit()` (no `await`); add `.catch(() => { })` to `new Audio(...).play()` (browsers reject autoplay when unmuted/unfocused).
   - Run `npx eslint "src/**/*.ts" --prune-suppressions` (or update exact counts in `eslint-suppressions.json` manually) so only genuinely remaining suppressions stay.

4. **Panel typing & redundant spreads**
   - `src/panel/panel.ts:298-300`: change `items: []` to `items: {}` and remove `as any` on line 402 (`delete this.progress.items[Number(key)]`).
   - `src/background/task.ts:443, 468`: replace `[...this.list].filter(...)` with `this.list.filter(...)`.

## Risks / Trade-offs

- **Risk**: Subtle behavioral drift in `exportFile` vs `finalizeDirectFile` error wrapping → **Mitigation**: Parameterize rejection classification and non-rejection handling explicitly, and run existing filename/finalization unit & integration tests.
- **Risk**: `eslint-suppressions.json` count mismatch failing `npm run lint` → **Mitigation**: Update suppressions via ESLint's suppression flag and verify `npm run lint` exits 0 with `--max-warnings=0`.
