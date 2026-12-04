# Tasks

## 1. Version Standard & Changelog Parser

- [x] 1.1 Add root `CHANGELOG.md` in Keep a Changelog format (documenting format conventions, an `[Unreleased]` section, and an initial numeric version section) and update `src/manifest.cson` `version` to numeric `X.Y.Z` (e.g., `3.3.0`); verify `package.json` remains unversioned and `src/manifest.cson` parses cleanly with `cson2json`.
- [x] 1.2 Implement a shared release metadata helper (`scripts/release-meta.cjs`) that validates strict numeric `X.Y.Z` versions, reads/updates `src/manifest.cson`, parses `CHANGELOG.md` into structured release JSON, and extracts a version's Markdown release notes; add unit tests in `tests/unit/release-meta.test.ts` covering valid/invalid versions, changelog parsing, and missing section detection, and verify `npm test` passes.

## 2. Build Integration & Versioned XPI Packaging

- [x] 2.1 Update `build.js` to validate the `X.Y.Z` manifest version, generate `dist/changelog.json` from `CHANGELOG.md` during both `build` and `--watch`, and emit `multithreaded-download-manager-<version>.unsigned.xpi` when `--xpi` is passed; verify `node build.js --xpi` produces the versioned archive containing `manifest.json` and `changelog.json` and fails on an invalid version.
- [x] 2.2 Update `.gitignore` to ignore `*.unsigned.xpi` and update `.github/workflows/release.yml` to discover and upload `multithreaded-download-manager-<version>.unsigned.xpi` instead of `dist.unsigned.xpi`; verify `git status` ignores generated `.unsigned.xpi` files and workflow YAML syntax is valid.

## 3. Options About Tab & Embedded Changelog UI

- [x] 3.1 Add About/version/changelog i18n keys (`about`, `version`, `changelog`, `changelogUnavailable`, `repository`) to `src/_locales/en/messages.cson` and verify `node build.js` regenerates `typings/generated/messages.d.ts` without TypeScript errors.
- [x] 3.2 Add the 5th **About** `x-tab` and page to `src/options/options.pug`, wire version display (`browser.runtime.getManifest().version`) and CSP-safe DOM rendering of `changelog.json` (with empty/error fallback) in `src/options/options.ts`, and add light/dark styles in `src/options/options.styl` and `src/common/theme/dark.styl`; add unit tests for the changelog DOM rendering / fallback logic and verify `npm test` and `node build.js` succeed.

## 4. Makefile Manual Release Workflow & Documentation

- [x] 4.1 Create `Makefile` with `build`, `test`, `xpi`, `clean`, `release` (validating `X.Y.Z`, optional `VERSION=X.Y.Z` bump, checking matching `CHANGELOG.md` section, running `npm test`, and building `multithreaded-download-manager-<version>.unsigned.xpi`), and optional `github-release` targets; verify `make build`, `make test`, `make xpi`, and `make release` succeed and `make release` exits non-zero when a version's changelog section is missing.
- [x] 4.2 Update `README.md` with the numeric `X.Y.Z` versioning convention, `CHANGELOG.md` usage, and `Makefile` build/release commands; verify every documented command runs as written.

## 5. End-to-End Verification

- [x] 5.1 Run `make clean && make release` and inspect the generated `multithreaded-download-manager-<version>.unsigned.xpi` archive to confirm `manifest.json`, `changelog.json`, and compiled `options/options.html` are present and consistent; manually verify the Options About tab in Firefox (light and dark themes, version match, changelog rendering, and links) and record browser observations.

## Workflow follow-up

- Archive the change after implementation and review requirements are satisfied.
- Verify the archived result.
