# release-packaging Specification

## Purpose

Defines single-source numeric semantic versioning, build-time changelog parsing and embedding, versioned unsigned XPI packaging, and Makefile-driven manual release workflows.

## Requirements

### Requirement: Single-source numeric X.Y.Z version in manifest
`src/manifest.cson` SHALL be the single master source of the extension version, and its `version` value SHALL conform to standard numeric semantic versioning (`MAJOR.MINOR.PATCH`, matching `/^\d+\.\d+\.\d+$/`). `package.json` SHALL remain private and unversioned.

#### Scenario: Valid numeric semver version builds cleanly
- **WHEN** `src/manifest.cson` declares a valid `X.Y.Z` version such as `3.3.0` and the build runs
- **THEN** `dist/manifest.json` contains `"version": "3.3.0"` and the build succeeds

#### Scenario: Invalid version format fails the build
- **WHEN** `src/manifest.cson` contains a non-numeric or malformed version such as `3.2b8` or `3.3.0-beta.1` and the build runs
- **THEN** the build fails with a clear error explaining that `X.Y.Z` numeric format is required

### Requirement: Build parses and embeds CHANGELOG.md
During build and watch runs, `build.js` SHALL parse the root `CHANGELOG.md` (Keep a Changelog format) into a structured `dist/changelog.json` asset included in the unpacked extension and packaged `.xpi`.

#### Scenario: Structured changelog asset generated on build
- **WHEN** `CHANGELOG.md` contains `## [X.Y.Z] - YYYY-MM-DD` (and optional `## [Unreleased]`) sections with `### <Category>` headings and `- <item>` bullets
- **THEN** `build.js` writes `dist/changelog.json` containing structured release objects preserving order, version, date, and grouped items

#### Scenario: Watch mode rebuilds changelog on edits
- **WHEN** `node build.js --watch` is running and `CHANGELOG.md` is modified
- **THEN** `dist/changelog.json` is regenerated automatically

### Requirement: Packaged XPI filename includes the manifest version
When packaging with `node build.js --xpi` (with or without `--7z`), the build SHALL emit `multithreaded-download-manager-<version>.unsigned.xpi` using the version from `src/manifest.cson`.

#### Scenario: Versioned unsigned XPI output
- **WHEN** `src/manifest.cson` has version `3.3.0` and `node build.js --xpi` runs
- **THEN** the resulting archive is written as `multithreaded-download-manager-3.3.0.unsigned.xpi` and contains both `manifest.json` and `changelog.json`

### Requirement: Manual release workflow driven by Makefile targets
The repository SHALL provide a `Makefile` exposing manual targets for building, testing, packaging, and preparing a release (`build`, `test`, `xpi`, `release`, and an optional `github-release` helper).

#### Scenario: Release target validates version and changelog before packaging
- **WHEN** a maintainer runs `make release` (or `make release VERSION=X.Y.Z`)
- **THEN** the workflow validates that the target version is `X.Y.Z`, verifies that `CHANGELOG.md` contains a matching `## [X.Y.Z]` section with at least one entry, runs `npm test`, and builds `multithreaded-download-manager-<version>.unsigned.xpi`

#### Scenario: Release target aborts when changelog section is missing
- **WHEN** a maintainer runs `make release` for a version without a matching `## [X.Y.Z]` entry in `CHANGELOG.md`
- **THEN** the command exits non-zero before producing or publishing a release artifact
