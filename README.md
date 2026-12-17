# Multithreaded Download Manager

Download manager extension for Firefox, with multithreading support.

> Independent fork of [jingyu9575/multithreaded-download-manager](https://github.com/jingyu9575/multithreaded-download-manager) using its own Firefox add-on ID (`{832f2e61-eeb8-427e-9d2c-fb2f31460026}`).

## Build

Install dependencies from the lockfile (or `npm install` when updating dependencies):

```sh
npm ci
```

Build the unpacked extension into `dist/`:

```sh
npm run build   # or: make build
```

Run type-checking, source lint, the unit and integration tests, or all checks together:

```sh
npm run typecheck   # or: make typecheck
npm run lint
npm test            # or: make test
npm run check       # or: make check (typecheck + lint + test + build)
```

Source lint checks TypeScript promise handling against a checked-in baseline. After fixing existing violations, run `npm run lint -- --prune-suppressions` to shrink the baseline.

Create and verify a versioned unsigned XPI package (`multithreaded-download-manager-<version>.unsigned.xpi`, requires `zip` or `7z`):

```sh
npm run package     # or: make xpi (uses zip)
npm run package:7z  # or: make xpi-7z (uses 7z)
```

Run `make help` to see all available build, test, watch, and cleanup targets.

## Versioning & Release

- **Single master version:** `src/manifest.cson` is the sole source of truth for the extension version and uses strict numeric `MAJOR.MINOR.PATCH` (`X.Y.Z`) semver. `package.json` remains private and unversioned.
- **Changelog:** Record user-facing changes in `CHANGELOG.md` using [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) headings (`## [X.Y.Z] - YYYY-MM-DD`, `### Added` / `Changed` / `Fixed` / `Removed`, `- item`). During `make build` / `make watch`, `CHANGELOG.md` is parsed into `dist/changelog.json` and displayed in the Options **About** tab.
- **Manual release:** Add a matching `## [X.Y.Z] - YYYY-MM-DD` section to `CHANGELOG.md`, then run:

```sh
make release
```

To bump `src/manifest.cson` and build a release in one step:

```sh
make release VERSION=3.3.0
```

`make release` validates the `X.Y.Z` version format, verifies a non-empty `CHANGELOG.md` entry exists, runs `npm test`, and packages `multithreaded-download-manager-<version>.unsigned.xpi`. To tag and upload the package to GitHub Releases manually (requires `gh` and a clean git worktree), run `make github-release`.

### Self-Distributed Firefox Signing & Auto-Updates

Standard Firefox Release/ESR requires extensions to be signed by Mozilla. This repository supports self-distributed (unlisted) signing via AMO and GitHub-hosted auto-updates (`updates.json`):

1. **Add-on identity & update URL:** `src/manifest.cson` declares add-on ID `{832f2e61-eeb8-427e-9d2c-fb2f31460026}`, `data_collection_permissions.required: ["none"]`, and `update_url: https://github.com/wl21st/multithreaded-download-manager/releases/latest/download/updates.json`.
2. **GitHub Actions secrets:** Add `AMO_JWT_ISSUER` and `AMO_JWT_SECRET` (from [AMO Developer Hub API Keys](https://addons.mozilla.org/developers/addon/api/key/)) to repository secrets.
3. **Automated release signing:** Publishing a GitHub Release triggers `.github/workflows/release.yml`, which lints `dist/` (`npm run lint:ext`), builds the AMO source archive (`npm run package:source`), signs an unlisted XPI (`npm run sign:unlisted`), generates `updates.json` with the signed XPI's SHA-256 hash, and uploads `multithreaded-download-manager-<version>-signed.xpi`, `updates.json`, and the source archive to the release.
4. **Local lint, source archive, and signing:**

```sh
npm run lint:ext        # or: make lint-ext
npm run package:source  # or: make source-zip
AMO_JWT_ISSUER=... AMO_JWT_SECRET=... npm run sign:unlisted
```

See `REVIEWER_GUIDE.md` for reproducible build instructions and AMO reviewer notes.

## Webpage Context Menu

When enabled in **Options → Interface** (*Add Download Manager context menu to links and selections*), you can choose either a single 1-click top-level item (default) or the full **Download Manager** submenu:

- **Download now** *(default)*: Registers a single top-level **MDM: Download now** entry that starts or queues a download immediately for a valid HTTP(S) link.
- **Add paused**: Registers a single top-level **MDM: Add paused** entry that collects a link as a paused task without issuing any download requests until you press **Start**.
- **Download options...**: Registers a single top-level **MDM: Download options...** entry that opens the prefilled task creation options dialog without starting a transfer until submitted.
- **Submenu (all actions)**: Opens a **Download Manager** submenu containing **Download now**, **Add paused**, **Download options...**, and **Open manager** (which opens or focuses the download manager tab without creating a task).

When text is selected on the page, choosing any download mode or submenu action opens the selected-links picker pinned to the invoking tab for review before creating tasks; **Add paused** switches the picker's primary submit button (and Enter) to create paused tasks, independently of the *Show "add paused" when creating tasks* option for ordinary dialogs.

## Download Queue Limits

In **Options → General** (*Download queue limits*), you can configure both the global simultaneous-download cap and optional exact-hostname overrides:

- **Global limit (`simultaneousTasks`):** Defaults to `10`. Missing or previously blank stored values fall back to `10`. Every active download counts toward this single global cap.
- **Per-host overrides:** Match exact normalized hostnames of the submitted download URL (case-insensitive, internationalized domain names canonicalized, trailing root dot ignored, shared across `http`/`https` and ports). Hosts without an override inherit the current global limit. Even if a host override exceeds the global limit, tasks for that host still obey the global cap together with all other hosts.
- **Slot lifetime (`Saving` behavior):** A task holds one global slot and one host slot from before startup through transfer and `Saving` (including direct-to-disk finalization, save-only retries, and legacy export) until it reaches `Completed` or stops after pause, reset, removal, or terminal failure.
- **Live limit updates:** Raising or removing a limit starts waiting `Queued` tasks automatically in enqueue order; lowering a limit below current usage lets active tasks finish while preventing further starts against that limit until usage falls below it. Invalid edits are rejected inline and leave the last valid configuration in effect.

## Filename recovery

Valid Chinese, Japanese, Korean and other Unicode names are preserved. Server
filenames and URL path segments are decoded once. Invalid bytes never silently
remove characters. Export validation repairs only characters incompatible with
Firefox or the platform, and keeps the original name in task details.

When a final save fails, completed data stays in extension storage. Open **Edit**,
change the filename if necessary, then press **Start** to retry saving without
fetching the payload again. Other payload settings require **Reset**, which
explicitly discards retained data. **Remove** also discards it. Clearing browser
extension data or uninstalling the extension removes retained data.

Only an explicit filename rejection triggers automatic naming recovery. The
extension tries Unicode-preserving repair and then at most one ASCII fallback,
retaining template subfolders, the save-dialog policy, and the original name.
Cancellation, disk space, permission, and unavailable-drive errors require a
manual retry. Task logs show escaped rejected components, code points, source,
encoding, backend and repair, excluding raw backend errors and request URLs.

The current backend is Firefox's browser-download export. Its conservative
budgets are 230 UTF-8 bytes per component (leaving collision/partial suffix
headroom), 240 UTF-16 units per relative Windows path, and 3800 UTF-8 bytes per
relative path elsewhere. Long components retain a safe extension and a stable
hash without splitting grapheme sequences. Absolute destination limits remain
browser/filesystem-dependent. Firefox's `uniquify` policy handles collisions;
names are never normalized or transliterated by the extension. A future native
backend must provide filesystem-specific validation.

## Direct-to-Disk Storage Helper (Desktop)

Downloads write directly to the selected destination filesystem via a zero-dependency Node.js Firefox Native Messaging companion host (`native-host/host.mjs`).

Publishing a completed download requires hard-link support on the destination filesystem. On filesystems such as exFAT and FAT32, publication fails and the partial file is retained.

Install, verify, or uninstall the per-user Native Messaging host manifest:

```sh
npm run helper:install    # or: make helper-install
npm run helper:verify     # or: make helper-verify
npm run helper:uninstall  # or: make helper-uninstall
```

You can also target a custom manifest directory during testing:

```sh
node native-host/install.mjs --install --manifest-dir /tmp/mdm-manifest
node native-host/install.mjs --verify --manifest-dir /tmp/mdm-manifest
node native-host/install.mjs --uninstall --manifest-dir /tmp/mdm-manifest
```

- **macOS / Linux:** Installs `multithreaded_download_manager_host.json` and a `.sh` wrapper embedding the absolute Node executable path under `~/Library/Application Support/Mozilla/NativeMessagingHosts` (macOS) or `~/.mozilla/native-messaging-hosts` (Linux). Note: sandboxed Snap/Flatpak Firefox packages restrict external Native Messaging hosts unless host portal permissions are configured.
- **Windows:** Installs the manifest, `.cmd` wrapper under `%APPDATA%\Mozilla\NativeMessagingHosts`, and `HKCU\Software\Mozilla\NativeMessagingHosts\multithreaded_download_manager_host`.
- **Android:** Desktop Native Messaging is not available on Firefox for Android; the extension reports an unavailable-helper error instead of silently staging in IndexedDB.

## Compatibility & Maintenance

### Supported Browser, Platform, and Backend Matrix

| Axis | Supported Scope | Verification & Notes |
| :--- | :--- | :--- |
| **Browser** | Firefox `140.0+` Desktop (ESR 140+) / `142.0+` Android (Manifest V2, `src/manifest.cson`) | Chromium-based browsers are unsupported. CI runs `web-ext lint --self-hosted --warnings-as-errors` in addition to `npm run typecheck`. |
| **Platform** | Desktop Windows, macOS, and Linux (primary); Firefox for Android (no native host) | CI verifies typecheck, Node unit/integration tests, and XPI packaging on Ubuntu Linux (Node 22). Android behavior is not exercised in automated CI. |
| **Connection backends** | `Streams` (`fetch` / `ReadableStream`) and `StreamFilter` (`browser.webRequest.filterResponseData`) | Exercised in unit/integration tests with `tests/helpers/range-server.ts` with bounded backpressure caps. |
| **Storage & export backends** | `DirectFile` (Native Messaging direct-to-disk `.part` + `.meta.json`, default for new tasks); `SegmentedFile` & `MutableFile` (legacy IndexedDB tasks preserved read-only for explicit migration/export) | `DirectFile` is verified end-to-end against `native-host/host.mjs` and temporary filesystems; legacy IndexedDB paths remain tested with `fake-indexeddb`. |

### Legacy Workarounds & Retirement Policy

Legacy browser workarounds are retained intentionally until a tested replacement or data migration exists:

- `MutableFileChunkStorage` (`src/background/chunk-storage.ts`, `src/util/storage.ts`): legacy `IDBMutableFile` storage retained only for compatibility with older tasks; `SegmentedFile` is the default (`MutableFile` is broken in Firefox 75+).
- `workaroundBlankPopup` (`src/background/open-window.ts`, `src/common/base.ts`): height-adjustment workaround for Firefox Bug 1402110 when `webext-oop` is disabled.
- `__workaround_bug_1546467` (`src/common/elements/x-tab.ts`): custom-element GC prototype retention for Firefox < 68 (`strict_min_version: 67.0`).
- `Blob.prototype.arrayBuffer` polyfill (`src/util/polyfills.ts`): fallback via `new Response(this).arrayBuffer()` for Firefox 67–68.
- Legacy website filename detection (`legacyFilename*` in `src/common/settings.ts`, `src/background/content-disposition.ts`): preserved for non-RFC-5987 servers.

### Dependency Audit Scope

- CI enforces `npm audit --audit-level=moderate` on lockfile installs (`npm ci`). All runtime extension code has zero npm package dependencies (`@types/firefox-webext-browser` is type-only); build/test tools reside in `devDependencies`.
- Vendored hashing sources under `src/lib/asmcrypto.js/` are checked into the repository and fall outside `npm audit` coverage.
