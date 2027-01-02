# Tasks

## 1. Deduplication

- [x] 1.1 Extract a shared `runWithFilenameFallback` helper in `src/background/multithreaded-task.ts` used by both `finalizeDirectFile` and `exportFile`, preserving backend-specific rejection predicates and unexpected-error handling; verify with `npm run typecheck` and existing download/filename tests.
- [x] 1.2 Extract a shared normalization helper in `src/background/download-history.ts` reused by `toStoredRecord` and `updateEntry`; verify with `npm run typecheck` and download history tests.

## 2. Low-Risk Lint & Hygiene Cleanup

- [x] 2.1 Remove unnecessary `async` keywords in `src/background/monitor.ts` (`onConnect` and `portListeners.set` callbacks) and `src/background/task.ts` (`Task.syncInit`), handle `new Audio(...).play()` rejection in `src/background/task.ts`, and update `eslint-suppressions.json`; verify `npm run lint` passes with `--max-warnings=0`.
- [x] 2.2 Change `XTaskElement.progress.items` initialization from `[]` to `{}` (and remove `as any` in `updateProgress`) in `src/panel/panel.ts`, and remove redundant `[...this.list]` copies before `.filter(...)` in `src/background/task.ts`; verify with `npm run typecheck`.

## 3. Verification

- [x] 3.1 Run `npm run check` and confirm typecheck, lint, tests, and build all pass with no behavior changes.
