[![Mozilla Add-on](https://img.shields.io/amo/v/multithreaded-download-manager.svg?style=flat-square)](https://addons.mozilla.org/firefox/addon/multithreaded-download-manager/) [![Mozilla Add-on](https://img.shields.io/amo/d/multithreaded-download-manager.svg?style=flat-square)](https://addons.mozilla.org/firefox/addon/multithreaded-download-manager/)

# Multithreaded Download Manager

Download manager extension for Firefox, with multithreading support.

## Build

Install the dependencies:

```sh
npm install
```

Build the unpacked extension into `dist/`:

```sh
make build
```

Run the unit and integration test suite:

```sh
make test
```

Create a versioned unsigned XPI package (`multithreaded-download-manager-<version>.unsigned.xpi`, requires `zip`):

```sh
make xpi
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
