# Tasks

## 1. Test Harness & Toolchain Setup

- [ ] 1.1 Add `fake-indexeddb` (and `@types/node` if needed for Node built-ins) to `devDependencies` in `package.json`, ignore `.test-dist` in `.gitignore`, and verify `npm install` + `tsc --noEmit` succeed
- [ ] 1.2 Create `tsconfig.test.json` (extending `tsconfig.json` with `outDir: ".test-dist"`) and `package.json` scripts (`test:build`, `test`) that generate `typings/generated/messages.d.ts`, emit ESM `.test-dist/package.json` (`{ "type": "module" }`), compile `src/` + `tests/`, and run `node --test`, verifying a smoke test passes with `npm test`
- [ ] 1.3 Implement `tests/helpers/webext-env.ts` (controllable `browser.storage.local`, `runtime`, `i18n`, `downloads`, `webRequest`, `window`/`document`/`location`, `crypto.getRandomValues`, and `fake-indexeddb` bindings) and verify importing `background/settings.js` and `background/task.js` succeeds under the preload shim
- [ ] 1.4 Implement `tests/helpers/range-server.ts` (in-process `node:http` server supporting `206` ranges, `200` fallback, `Content-Disposition`, `Content-Length` mismatches, HTTP error statuses, and controllable stream delays/aborts) and verify clean startup and teardown with no open handles

## 2. Unit Tests (Pure & Lightly Shimmed Modules)

- [ ] 2.1 Add unit tests for `src/common/common.ts` (`isValidProtocol`, `isValidProtocolURL`, `toHyphenCase`, `formatSize`, `formatTimeSpan`) and `src/common/task-data.ts` (`DownloadState` predicates, `TaskData.isEditable`, `TaskData.default`) and verify passing execution via `node --test`
- [ ] 2.2 Add unit tests for `src/util/promise.ts` (`Deferred`, `CriticalSection` ordering and error recovery, `Timer` start/startOnce/stop/non-concurrency), `src/util/error.ts` (`ReportedError`, `isError`, `isAbortError`, `assert`), and `src/background/logger.ts` and verify passing execution
- [ ] 2.3 Add unit tests for `src/background/content-disposition.ts` (`parseContentDisposition`, `parseURLEncodedFilename` covering RFC 5987 UTF-8/legacy encodings, RFC 2047 B/Q, URL-encoded/non-standard filenames, and documented edge cases) and verify passing execution
- [ ] 2.4 Add unit tests for `src/background/filename-template.ts` (`resolveFilenameTemplate` covering `*name*`, `*base*`, `*ext*`, `*url*`, `*referer*`, `*host*`, `*inum*`, date/time/`*00*`, `*text*`, Windows/Android/Linux illegal-character replacement, `..` traversal, and Windows reserved device names) and verify passing execution
- [ ] 2.5 Add unit tests for `src/background/monitor.ts` (`isContentTypeIncluded`, `monitorDownloadListener` MIME/size/status filtering) and `src/_locales/*` key/placeholder parity against `src/_locales/en/messages.cson` and verify passing execution

## 3. Integration Tests (Storage, HTTP Connections, Lifecycle, RPC)

- [ ] 3.1 Add integration tests for `SimpleStorage` (`src/util/storage.ts`) and `SegmentedFileChunkStorage` (`src/background/chunk-storage.ts`) backed by `fake-indexeddb`, verifying migrations, transactions, multi-chunk write/load/flush/getFile/readSlices/reset, and verify passing execution
- [ ] 3.2 Add integration tests for `Connection` / `StreamsConnection` (`src/background/connection.ts`) against `tests/helpers/range-server.ts` covering headers, `206` range reads, `expectedSize` fatal errors, HTTP `4xx`/`5xx` failures, `Content-Disposition`, and abort cleanup, and verify passing execution
- [ ] 3.3 Add integration tests for `Task` and `MultithreadedTask` (`src/background/task.ts`, `src/background/multithreaded-task.ts`, `src/background/browser-download.ts`) verifying end-to-end multi-thread `206` downloads, `200` fallback, pause/resume, `editData`, `reset`/`remove`, `verifyChecksum`, and `browser.downloads.onChanged`/`onErased` settlement
- [ ] 3.4 Add integration tests for `BackgroundRemote` and `registerRemoteHandler`/`remoteProxy` (`src/background/background.ts`, `src/util/webext/remote.ts`) verifying `createTask`, `callTaskMethod`, `getTaskData`, `editTaskData`, `getTaskLog`, and unknown-method/disconnected-receiver handling

## 4. Full Pre-Release Verification

- [ ] 4.1 Run the full `npm test` suite and coverage run (`node --experimental-test-coverage`) plus `node build`, confirming zero failing tests, zero leaked timers/handles, and documented baseline coverage + any pre-existing defect notes
