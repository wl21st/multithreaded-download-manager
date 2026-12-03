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

## [3.3.0] - 2026-12-03

### Added
- Options **About** tab displaying the extension version, project and license links, and embedded release changelog.
- Single-source numeric `X.Y.Z` versioning in `src/manifest.cson`, build-time `CHANGELOG.md` parsing into `dist/changelog.json`, versioned `multithreaded-download-manager-<version>.unsigned.xpi` packaging, and `Makefile` release workflow targets.
- Pre-release unit and integration test suite under `tests/`.

### Fixed
- Preserved valid Unicode filenames during download and final save, with automatic filename recovery and retained completed data for safe retries.
