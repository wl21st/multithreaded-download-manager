# Proposal

## Why

A few pockets of low-risk duplication, minor type mismatches, and trivial suppressed lint errors slow down maintenance without delivering any architectural value: duplicated 55-line filename fallback retry loops, duplicated history record normalization, unnecessary `async` callbacks, and small type/allocation cleanups. Addressing these together keeps the codebase cleaner while leaving behavior unchanged.

## What Changes

- **Deduplicate filename repair/fallback retry loop (`src/background/multithreaded-task.ts`)**: extract a shared private helper (e.g., `runWithFilenameFallback`) used by both `finalizeDirectFile` and `exportFile` to eliminate ~55 lines of duplicated candidate selection, repair, diagnostic formatting, and retry logic.
- **Deduplicate download history record normalization (`src/background/download-history.ts`)**: extract a shared helper for computing `importedIndex`, `normalizedUrlKey`, `normalizedFinalUrlKey`, and stripping redundant `finalUrl*` fields so `toStoredRecord` and `updateEntry` stay in sync.
- **Trivial promise-lint / `eslint-suppressions.json` cleanup**:
  - Remove unnecessary `async` keywords from `browser.runtime.onConnect.addListener` and `portListeners.set` in `src/background/monitor.ts` and from `Task.syncInit()` in `src/background/task.ts`.
  - Handle the promise returned by `new Audio(...).play()` in `src/background/task.ts` (`void ...play().catch(() => { })`).
  - Prune the resolved entries from `eslint-suppressions.json` so `npm run lint` stays clean with `--max-warnings=0`.
- **Minor typing & hygiene cleanups**:
  - Initialize `XTaskElement.progress.items` as `{}` instead of `[]` in `src/panel/panel.ts` and remove the `key as any` cast in `updateProgress`.
  - Remove redundant `[...this.list]` copies before `.filter(...)` in `Task.countProgressing()` and `Task.getTooltip()` in `src/background/task.ts`.

### Explicitly Out of Scope

- Decomposing `src/background/multithreaded-task.ts` (1,732 lines) into smaller modules
- Upgrading TypeScript from `^4.9.5` to `5.x`
- Bulk-resolving all remaining `eslint-suppressions.json` entries across all 17 files

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. This is a pure refactor and lint/hygiene cleanup with no spec-level behavior changes. This change sets `skip_specs: true` in `.openspec.yaml`.

## Impact

- `src/background/multithreaded-task.ts`
- `src/background/download-history.ts`
- `src/background/monitor.ts`
- `src/background/task.ts`
- `src/panel/panel.ts`
- `eslint-suppressions.json`
- No dependency, manifest, or user-visible behavior changes
