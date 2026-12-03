# Proposal

## Why

The codebase (~4,940 lines of TypeScript across `src/`) currently has zero automated unit or integration tests and no `"test"` script before release. Adding a dedicated pre-release test suite establishes fast, repeatable regression coverage across core utilities, filename parsing/templating, storage, HTTP connection handling, task lifecycle, and locale parity without modifying production download behavior or blocking on broader build/audit work.

## What Changes

- Add a TypeScript-compiled `node:test` test suite under `tests/` (`unit/` and `integration/`) compiled via a dedicated `tsconfig.test.json` and invoked via `npm test`.
- Provide a lightweight test harness (`tests/helpers/`) that shims WebExtension (`browser.*`), DOM (`window`, `document`, `location`), `fetch`, and IndexedDB (`fake-indexeddb`) boundaries, plus an in-process Node HTTP range server for integration tests.
- Add unit test coverage for pure and lightly shimmed modules: `src/common/common.ts`, `src/common/task-data.ts`, `src/util/promise.ts`, `src/util/error.ts`, `src/background/logger.ts`, `src/background/content-disposition.ts`, `src/background/filename-template.ts`, `src/background/monitor.ts`, and `src/_locales/*` key/placeholder parity.
- Add integration test coverage for `SimpleStorage` and `SegmentedFileChunkStorage` (`src/util/storage.ts`, `src/background/chunk-storage.ts`), `Task` persistence/migrations/editing/removal (`src/background/task.ts`), `MultithreadedTask` + `Connection` (`206` range splits, `200` fallback, pause/resume, server errors, checksums, and `browser.downloads` completion/erase events via `src/background/browser-download.ts`), and `BackgroundRemote`/`remoteProxy` dispatch (`src/background/background.ts`, `src/util/webext/remote.ts`).
- Defer or isolate import-time browser side effects only where minimally needed for testability, or document known pre-existing defects discovered by characterization tests for separate fix changes (`make-download-task-lifecycle-reliable`, `validate-http-range-and-resource-identity`, `preserve-unicode-filenames-and-recover-save-errors`, `validate-runtime-messages-and-persisted-state`).
- Out of scope: altering production download/UI behavior, DOM widget testing for `panel/`/`dialog/`/`options/` custom elements, `build.js` watch-mode refactoring, and live Firefox/Playwright E2E automation.

## Capabilities

### New Capabilities

None. This change adds verification tooling and automated unit/integration tests for existing behavior without introducing or changing product requirements (`skip_specs: true`).

### Modified Capabilities

None.

## Impact

- Adds `tests/` (`unit/`, `integration/`, `helpers/`), `tsconfig.test.json`, `"test"` script in `package.json`, and `fake-indexeddb` (plus `@types/node` if needed for `tsconfig.test.json`) in `devDependencies`.
- Read-only inspection of `src/background/settings.ts`, `src/background/filename-template.ts`, `src/background/browser-download.ts`, `src/background/task.ts`, `src/background/connection.ts`, and `src/util/storage.ts` shows top-level import-time browser/IndexedDB calls; tests will initialize a preload shim before importing compiled modules (keeping production `src/` unchanged unless a minimal non-behavioral export is needed).
- Coordinates with `make-builds-and-maintenance-verifiable` (which owns `build.js`, CI Node upgrade from Node 12, and dependency audits) so `npm test` can plug directly into PR/release CI once CI runs Node 20+.
