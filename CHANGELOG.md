# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project uses numeric `MAJOR.MINOR.PATCH` (`X.Y.Z`) versioning in `src/manifest.cson`.

<!--
Format conventions for build-time parsing (`scripts/release-meta.cjs`):
- Release headings: `## [X.Y.Z] - YYYY-MM-DD` (or `## [Unreleased]`)
- Category headings: `### Added`, `### Changed`, `### Fixed`, `### Removed`
- Entries: `- Single-line summary of the change`
-->
## [3.12.1] - 2027-01-02

### Changed
- Pipelined download history admission lookups inside a single readonly IndexedDB transaction and batched multi-URL admission checks (`DuplicateUrlGuard.admitBatch`) with key deduplication to reduce lookup overhead.
- Added an early empty-map guard to `onBeforeSendHeaders`, batched panel startup IPC checks with `Promise.all`, and tallied duplicate history URL counts from the rows already loaded by `store.getAll()`.
- Deduplicated filename fallback handling (`runWithFilenameFallback`), download history record normalization (`normalizeStoredRecord`), and removed unnecessary `async` callbacks, redundant `[...this.list]` copies, and `progress.items` typing mismatch.

### Fixed
- Coerced legacy v1 string-typed network parameters to numbers on startup (`typeof value === 'string'`).
- Cleared the 10 s abort timer in `SiteHandlerInvoker.invoke` when the handler settles, caught `connection.onStopped` rejections, and separated `StreamFilter.onstop` from `onerror` to avoid false-positive warnings on normal stream completion.
- Handled `new Audio(...).play()` rejections in `Task.playAllCompletedSound` and aligned `#clear-completed-tasks` with `#clear-failed-tasks`.

## [3.12.0] - 2026-12-26

### Fixed
- Ensured the About tab changelog in the release XPI lists releases newest first.

## [3.11.0] - 2026-12-26

### Added
- Explain skipped downloads by reason without showing URLs in webpage feedback, Option-click, and the Add, Create, and Monitor dialogs. Users can retry one skipped download or URL edit at a time. (#27)

### Changed
- Per-host queue limit rules now match by hostname. (#27)
- Filename previews and exports share the same sanitization code. The Edit dialog and panel share the same fallback for loading settings and filename encoding. (#30)

### Fixed
- Pausing while a checkpoint times out now ends the download as failed with its checkpoint kept, so it can resume, instead of silently pausing. (#27, #28)
- Direct-storage transfers are serialized, and native-host requests time out (15 s for quick requests, 5 min for checksum verification and finalization) instead of hanging. (#27)
- A queue limit that fails to save shows an error and keeps the last saved value. (#27)
- Webpage link menu mode and visibility changes apply after the menu rebuilds. (#27)
- A removed download whose file was already published keeps its downloaded history status. (#27, #28)

## [3.10.1] - 2026-12-24

### Fixed
- Reconcile stale queued/downloading/paused download history rows so failed URLs can be re-downloaded instead of being blocked as duplicates (#23)

## [3.10.0] - 2026-12-23

### Added
- Restore click-mutated link hrefs and sanitize repeated query suffixes (#19)

### Changed
- Repeated-query URL normalization (`normalizeRepeatedQueryUrls`) now applies only to duplicate-matching keys on both sides instead of rewriting incoming URLs, preserving the original incoming URL in queued tasks (`submittedUrl` and initial `url` for downloads and pause/resume) and download history (`url` and raw `urlKey`). (#22)
- Upgraded `download_history` IndexedDB schema to version 3 with `normalizedUrlKey`/`normalizedFinalUrlKey` fields and secondary indexes (backfilled automatically from existing records); older builds cannot open a v3 database (`VersionError`). (#22)

## [3.9.2] - 2026-12-20

### Changed
- Extracted duplicate URL admission logic into a standalone decoupled `DuplicateUrlGuard` class (`src/common/url-admission.ts`) operating through abstract transient-queue and persistent-history interfaces.
- Normalized HTTP(S) URLs for comparison per RFC 3986 / WHATWG URL specifications (scheme/host case, default ports, dot-segments, unreserved percent-encoding decoding, uppercase percent-encoding hex, trailing empty query, and fragment stripping) while preserving query values and order.

### Fixed
- Tracked and matched both `submittedUrl` and redirected final `url` (`finalUrlKey`) across active tasks and persistent download history (`download_history` v2) so redirected downloads cannot create duplicates.
- Blocked all non-failed persistent history statuses (`downloaded`, `queued`, `downloading`, `paused`) alongside active transient tasks while continuing to allow failed-only URLs.
- Serialized and tracked per-task history persistence writes with lazy recovery on completion and unpersisted-completion fallback so completed downloads cannot bypass duplicate detection.
- Prevented editing an existing task's URL to a duplicate URL, pre-checked duplicates in download monitor prompt mode (`askForOptions`) before opening the dialog, and synced the built extension version.

## [3.9.1] - 2026-12-20

### Added
- Batch-select downloads in the panel and filter tasks by download state.

## [3.9.0] - 2026-12-20

### Added
- Persistent download history stored in IndexedDB with URL deduplication, so completed downloads block re-adding while removed incomplete tasks are marked failed.
- "Ignore download history" override via a non-persistent dialog checkbox and Option+Shift+Click in both click modes.
- History page with search, status/source/duplicate filters, paging, delete, and idempotent CSV import/export, plus a panel toolbar entry.
- Keyword filter in the download panel.

### Changed
- Improved download panel confirmations and default window behavior.

### Fixed
- Resolved download panel performance and interaction regressions, with cached formatters/templates and throttled progress renders.

## [3.8.5] - 2026-12-16

### Changed
- Coalesced small network chunks in `MultithreadedTask.runDirectPump()` toward the write frame limit (raised from `256 KiB` to `512 KiB`) with a 150 ms flush timer, added 4 MiB / 2 MiB backpressure hysteresis, and modernized `uint8ArrayToBase64()` to prefer `Uint8Array.prototype.toBase64()`.

### Fixed
- Throttled direct-storage `syncProgress()` updates to at most every 250 ms during active pumping and removed redundant per-pump `conn.prepare()` calls to eliminate UI/IPC flooding.
- Replaced quadratic (`O(N²)`) buffer copying in `Connection.read(maxBytes)` and `native-host` `FrameDecoder.push()` with head-first chunk consumption and chunk-list frame assembly.
- Eliminated duplicate Base64 decoding and character-by-character UTF-16 validation scans on `writeChunk` payloads in `native-host`.

## [3.8.4] - 2026-12-14

### Fixed
- Resolved GitHub Code Scanning alerts: used unbiased rejection sampling in `cryptoRandomString`, anchored and escaped the Google Docs hostname regex in site handlers, replaced all CR/LF characters in link text extraction, looped HTML comment stripping in release metadata parsing, and tightened test assertions and mock route handler type checks.

## [3.8.3] - 2026-12-12

### Changed
- Replaced the macOS Option-click download shortcut with two opt-in Options → Interface settings (off by default; reload open pages after changing): **Silent download on plain left-click** (starts a download on HTTP(S) links with brief on-page feedback and a configurable filename mode defaulting to **Tab title + filename**) and **Launch download options dialog on Option-click** (opens the pre-filled Edit/Options dialog instead of Firefox's optional Save Link action, while leaving `Cmd+click`, `Cmd+Option+click`, `Shift+click`, and `Ctrl+click` unchanged).

## [3.8.2] - 2026-12-09

### Added
- Enable **Download links with Option-click** in Options → Interface on macOS to start a download with your usual settings and see a brief on-page confirmation.

## [3.8.1] - 2026-12-07

### Added
- In-panel Edit Task modal in the download manager panel so editing existing tasks opens directly inside the panel without spawning a new browser popup window.

### Changed
- Moved custom CSS storage into extension `Settings` (`browser.storage.local`) with a one-time legacy `etc` IndexedDB migration, pre-applied cached theme and custom CSS before body paint, and replaced runtime CSS `@import` chains with parallel `<link>` stylesheets.
- Consolidated Edit dialog initialization into a single memory-backed background RPC (`getEditDialogInitData`) with single-pass filename suggestion rendering and consolidated popup window geometry updates.

### Fixed
- Gated Edit dialog readiness until required fields finish loading so pressing `Enter` immediately after opening no longer triggers premature validation focus onto thread count (`maxThreads`) or URL.

## [3.8.0] - 2026-12-07

### Added
- Up to five ranked filename suggestions in the Edit dialog, using the task URL, source tab title, and server filename. New tasks start with the top suggestion, and the dialog remembers explicitly selected presets.

### Changed
- Enter activates the highlighted Download or OK button in editable dialogs, including when a selector has focus. Secondary controls keep their usual keyboard behavior.

## [3.7.0] - 2026-12-06

### Added
- Configurable per-host simultaneous download limits (`hostDownloadLimits`) in **Options → General** (*Download queue limits*) with inline validation, matching normalized exact hostnames of submitted download URLs while other hosts inherit the global limit.
- Ordered download queue scheduler that admits eligible `Queued` tasks in enqueue order (skipping saturated hosts so other hosts continue) and automatically drains waiting tasks when capacity opens or limits are raised.
- Firefox-compatible extension version validation in release tooling and generated distribution manifests, rejecting leading-zero and overlong numeric segments.

### Changed
- Defaulted the global simultaneous download limit (`simultaneousTasks`) to `10` (including missing or previously blank stored values) and held both global and host capacity slots from task startup through `Saving` until `Completed` or stopped-attempt cleanup, while letting existing downloads finish when a limit is lowered.

## [3.5.0] - 2026-12-06

### Added
- `%title` filename-template placeholder with configurable handling when the source tab has no title.
- Filename-template presets and live preview in **Options**, plus preset and placeholder pickers in task dialogs.

### Changed
- Use the source tab title for downloads started from webpage context menus and monitored browser downloads.

## [3.4.2] - 2026-12-04

### Added
- Skip URLs already in the download manager and show one notification per submission with the skipped count.

### Changed
- When a completed native download shares an existing filename, save it with the first available suffix such as `_001` or `_002` before the extension.

## [3.4.1] - 2026-12-04

### Added
- Configurable webpage context-menu selector (`addContextMenuToLinkType`) in **Options → Interface** supporting 1-click top-level modes (**Download now**, **Add paused**, **Download options...**) with concise `MDM:` labels alongside **Submenu (all actions)**.

### Changed
- Defaulted the webpage link/selection context menu to a single 1-click top-level **MDM: Download now** entry, registering only the active mode's menu items at runtime so Firefox does not auto-group them into an extra submenu.

## [3.4.0] - 2026-12-04

### Added
- Direct-to-disk download storage via a zero-dependency Node.js Firefox Native Messaging companion host (`native-host/host.mjs`, `npm run helper:install|verify|uninstall`), writing directly to the selected destination with `.part` and `.meta.json` checkpoints, collision handling, and legacy IndexedDB task migration.
- Global download destination configuration in **Options**, per-task destination visibility and editing in task dialogs, and native helper status diagnostics with an unavailable-helper banner in the manager panel.
- Webpage **Download Manager** context submenu on links and selections with **Download now**, **Add paused**, **Download options...**, and **Open manager** actions, plus paused creation mode in the selected-links picker.

### Changed
- Set direct-to-disk storage (`DirectFile`) as the default backend for new downloads while keeping legacy `SegmentedFile` and `MutableFile` IndexedDB tasks read-only for explicit export or migration, and reporting an unavailable-helper error on unsupported platforms (such as Firefox for Android).

### Fixed
- Improved direct-to-disk download reliability and lifecycle recovery, including bounded connection backpressure, durable directory and checkpoint syncing, hard-link publication checks with `.part` retention on failure, pause/resume/reset cleanup, and recovery of orphaned direct-download state.

## [3.3.1] - 2026-12-03

### Changed
- Made `build.js` fail fast on child errors, nonzero exits, and signals; clean `dist/` before builds; verify unpacked `dist/` and packaged XPI archive parity; and skip emitting broken standalone Pug partial HTML files.
- Improved `--watch` mode to handle added/deleted files and directories, rebuild dependent `.pug` pages on partial edits, and regenerate `typings/generated/messages.d.ts` in dependency order.
- Replaced `pug-cli` with `pug@^3.0.4` and upgraded `stylus` to `^0.63.0`, bringing `npm audit` to 0 vulnerabilities; added explicit `npm` build/typecheck/package/check scripts and Node 22 lockfile-based CI and release workflows.
- Documented supported browser/platform/backend combinations, legacy workaround retirement criteria, and audit scope in `README.md`.

## [3.3.0] - 2026-12-03

### Added
- Options **About** tab displaying the extension version, project and license links, and embedded release changelog.
- Single-source numeric `X.Y.Z` versioning in `src/manifest.cson`, build-time `CHANGELOG.md` parsing into `dist/changelog.json`, versioned `multithreaded-download-manager-<version>.unsigned.xpi` packaging, and `Makefile` release workflow targets.
- Pre-release unit and integration test suite under `tests/`.

### Fixed
- Preserved valid Unicode filenames during download and final save, with automatic filename recovery and retained completed data for safe retries.
