# Proposal

## Why

The extension currently hardcodes a legacy pre-release string (`3.2b8`) in `src/manifest.cson`, packages every build to an unversioned `dist.unsigned.xpi`, has no `CHANGELOG.md`, and gives users no way to inspect the installed version or release history inside the extension. Standardizing on numeric `X.Y.Z` versioning, embedding a curated changelog into an About tab, and providing repeatable `Makefile` targets makes manual builds and releases traceable and user-friendly.

## What Changes

- Standardize extension versioning on numeric `X.Y.Z` semver with `src/manifest.cson` as the single master source (`package.json` remains unversioned and private).
- Add a root `CHANGELOG.md` following Keep a Changelog format (`## [X.Y.Z] - YYYY-MM-DD` / `## [Unreleased]`).
- Extend `build.js` to validate the `X.Y.Z` version format, parse and embed `CHANGELOG.md` into `dist/changelog.json` (and copy/bundle it into the packaged extension), and emit versioned packages named `multithreaded-download-manager-<version>.unsigned.xpi`.
- Add a new **About** tab to the Options page (`src/options/`) displaying the extension name, runtime manifest version, repository/license links, and the embedded changelog rendered safely via DOM APIs (no runtime Markdown dependency, CSP-safe).
- Add a `Makefile` with manual build, test, packaging, and release targets (`build`, `test`, `xpi`, `release`, plus an optional `github-release` helper) that validate version/changelog alignment before producing release artifacts.
- Update `.gitignore`, `README.md`, and `.github/workflows/release.yml` to reflect versioned `*.unsigned.xpi` artifacts and changelog extraction.
- Out of scope: automated tag-push release publishing, changing download runtime behavior, and rewriting `build.js` error-handling/CI Node upgrades tracked by `make-builds-and-maintenance-verifiable` (beyond ensuring version/changelog steps fail on invalid input).

## Capabilities

### New Capabilities
- `about-changelog`: Options About tab presenting the extension version, project/license metadata, and embedded changelog entries rendered safely in the extension UI.
- `release-packaging`: Single-source `X.Y.Z` versioning, build-time changelog parsing/embedding, versioned `.unsigned.xpi` packaging, and `Makefile`-driven manual release targets.

### Modified Capabilities
<!-- None. -->

## Impact

- Build and release tooling: `build.js`, new `Makefile`, new `CHANGELOG.md`, `.gitignore`, `README.md`, `.github/workflows/release.yml`.
- Manifest and UI: `src/manifest.cson`, `src/options/options.pug`, `src/options/options.ts`, `src/options/options.styl`, `src/common/theme/dark.styl` (if needed for About styling), and locale files under `src/_locales/*/messages.cson`.
- Tests: unit tests under `tests/unit/` covering `X.Y.Z` version validation, `CHANGELOG.md` parsing/extraction, and versioned artifact naming.
