# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project uses numeric `MAJOR.MINOR.PATCH` (`X.Y.Z`) versioning in `src/manifest.cson`.

<!--
Format conventions for build-time parsing (`scripts/release-meta.cjs`):
- Release headings: `## [X.Y.Z] - YYYY-MM-DD` (or `## [Unreleased]`)
- Category headings: `### Added`, `### Changed`, `### Fixed`, `### Removed`
- Entries: `- Single-line summary of the change`
-->

## [Unreleased]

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
