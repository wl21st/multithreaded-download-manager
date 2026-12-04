# Design

## Context

The extension currently stores `version: '3.2b8'` in `src/manifest.cson`, leaves `package.json` private and unversioned, has no `CHANGELOG.md`, and always packages to `dist.unsigned.xpi`. The Options page (`src/options/options.pug` and `src/options/options.ts`) uses custom `x-tabs` with four tabs (`general`, `interface`, `network`, `advanced`) and zero runtime npm dependencies under Firefox Manifest V2 CSP. Releases are manual, and `.github/workflows/release.yml` currently uploads `dist.unsigned.xpi` on GitHub release creation.

## Goals / Non-Goals

**Goals:**
- Enforce `src/manifest.cson` as the single master source for standard numeric `X.Y.Z` versions.
- Parse root `CHANGELOG.md` at build time into `dist/changelog.json` with zero new runtime dependencies.
- Display extension version, project/license links, and embedded changelog in a new Options **About** tab (light and dark theme compatible, CSP-safe).
- Emit versioned packages named `multithreaded-download-manager-<version>.unsigned.xpi`.
- Provide a clean `Makefile` for manual `build`, `test`, `xpi`, `release`, and optional `github-release` operations, plus helper Node scripts testable with `node --test`.

**Non-Goals:**
- Automatic publishing on `git push` tag triggers.
- Adding a runtime Markdown parser or third-party UI framework to the extension bundle.
- Migrating CI Node versions or fixing unrelated `build.js` child-process error handling already scoped in `make-builds-and-maintenance-verifiable` (only new version/changelog/release helpers enforce strict exit failures here).
- Translating all existing locales beyond adding English keys and graceful fallback (other locales fall back to `en` in WebExtensions automatically).

## Decisions

### 1. Single Master Version in `src/manifest.cson` (`X.Y.Z`)
- **Decision:** Keep `src/manifest.cson` as the sole version source using strict numeric `MAJOR.MINOR.PATCH` (`/^\d+\.\d+\.\d+$/`), and keep `package.json` without a `version` field.
- **Rationale:** Numeric `X.Y.Z` is valid in Firefox WebExtension manifests, AMO submissions, and semver tooling without string translation. Keeping `package.json` unversioned eliminates drift between two files.
- **Alternative considered:** Driving `manifest.json` from `package.json` or git tags. Rejected because npm pre-release hyphens (`-beta.1`) are invalid in Firefox manifests and tag-only versions complicate local unpacked builds.

### 2. Build-Time `CHANGELOG.md` Parsing into `dist/changelog.json`
- **Decision:** Introduce a small pure-JS helper module (e.g., `scripts/release-meta.cjs` or similar shared by `build.js`, `Makefile`, and unit tests) that:
  1. Reads and validates `version` from `src/manifest.cson` (or compiled `dist/manifest.json`).
  2. Parses Keep a Changelog sections (`## [X.Y.Z] - YYYY-MM-DD` and optional `## [Unreleased]`, `### Category`, `- bullet`) into `{ releases: [{ version, date, sections: [{ title, items }] }] }`.
  3. Extracts the raw Markdown section for a specific `X.Y.Z` version (for release notes).
- **Rationale:** Parsing at build time keeps the extension runtime dependency-free, avoids `innerHTML` under Firefox MV2 CSP, allows build/release validation to catch malformed or missing changelog entries early, and lets unit tests verify parser behavior directly.
- **Alternative considered:** Embedding raw `CHANGELOG.md` and displaying it in `<pre>` or parsing Markdown in `options.ts`. Rejected because `<pre>` looks unpolished and runtime parsing duplicates build-time validation logic.

### 3. Options **About** Tab (`src/options/`)
- **Decision:** Add a 5th `x-tab` (`about`) in `src/options/options.pug` with an SVG icon, displaying:
  - Extension icon, name (`__MSG_extensionName__`), and runtime version (`browser.runtime.getManifest().version`).
  - Links to the GitHub repository and `/lib/LICENSE-3RD-PARTY.txt`.
  - Scrollable changelog container populated by `fetch('../changelog.json')` (or `browser.runtime.getURL('changelog.json')`) using `document.createElement` and `textContent`.
- **Rationale:** Matches existing `x-tabs` UX, respects `dark.styl` theme tokens, and guarantees the displayed version always matches the installed manifest.

### 4. Manual Release Workflow via `Makefile`
- **Decision:** Add a `Makefile` with targets:
  - `make build`: runs `node build.js`
  - `make test`: runs `npm test`
  - `make xpi`: runs `node build.js --xpi` -> `multithreaded-download-manager-<version>.unsigned.xpi`
  - `make release [VERSION=X.Y.Z]`: if `VERSION` is supplied, updates `src/manifest.cson` (validating `X.Y.Z`); verifies `CHANGELOG.md` has a non-empty `## [<version>]` section; runs `npm test`; runs `node build.js --xpi`; prints the artifact path and release notes summary.
  - `make github-release`: optional manual step that checks git cleanliness, tags `v<version>`, and invokes `gh release create` with extracted changelog notes and `multithreaded-download-manager-<version>.unsigned.xpi`.
- **Rationale:** Keeps `make release` local-safe and side-effect minimal by default while still making GitHub Release publishing one explicit command when desired.
- **CI alignment:** Update `.github/workflows/release.yml` to discover/upload `multithreaded-download-manager-<version>.unsigned.xpi` (reading version from `dist/manifest.json`) instead of the hardcoded `dist.unsigned.xpi`.

## Risks / Trade-offs

- **Keep a Changelog format sensitivity:** Free-form edits in `CHANGELOG.md` could be skipped if headings do not follow `## [X.Y.Z]` / `### Category` / `- item`. Mitigation: document the format at the top of `CHANGELOG.md` and fail `make release` if the target version section is missing or empty.
- **Unzipped / stale artifacts:** Old `multithreaded-download-manager-*.unsigned.xpi` files may accumulate locally. Mitigation: ignore `*.unsigned.xpi` in `.gitignore` and provide a `make clean` target.
- **Locale coverage:** Adding new i18n keys (`about`, `version`, `changelog`, `changelogUnavailable`) to `src/_locales/en/messages.cson` means non-English locales will display English fallback strings until translated. Mitigation: standard WebExtension fallback handles this cleanly without runtime errors.
