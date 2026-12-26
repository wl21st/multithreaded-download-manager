# Repository Rules

## Release & PR Workflow

- **Release label check (`.github/workflows/ci.yml`):**
  - CI runs on `pull_request` events: `opened`, `synchronize`, `reopened`, `labeled`, `unlabeled`.
  - When a PR has the `release` label, CI verifies that:
    1. `src/manifest.cson` `version` is strictly greater (semver `X.Y.Z`) than `origin/${BASE_REF}`.
    2. `CHANGELOG.md` is updated compared to `origin/${BASE_REF}`.
    3. `node scripts/release-meta.cjs check-changelog` passes for the updated version (a `## [X.Y.Z]` section with at least one bullet entry).
  - Branch names are **not** required to be `release/vX.Y.Z` for version bumps; the `release` label controls the check and release trigger.

- **Build & publish release (`.github/workflows/release.yml`):**
  - Triggered on `release` `created`, `pull_request` `closed` (on `master`/`main`, when merged with the `release` label), and manually via `workflow_dispatch` (with input `tag`).
  - On a merged PR with the `release` label, it compares `base.sha` (fallback `HEAD^1`) against the merged commit and only builds, tags (`vX.Y.Z`), creates the GitHub Release, uploads artifacts (`*.unsigned.xpi`, `*-source.zip`), and signs/publishes (`*-signed.xpi`, `updates.json` when AMO secrets are configured) if `src/manifest.cson` version is strictly greater than base, `CHANGELOG.md` is updated, and `check-changelog` passes.
  - Otherwise it skips the release build with a notice.

- **Legacy `release-pr.yml`:**
  - The `prepare` job (previously triggered on merged PRs with the `release` label when the head branch did not start with `release/`) has been removed.
  - Only the `publish` job for `release/` branches (on `master`/`main`, without the `release` label to avoid racing `release.yml`) remains in `.github/workflows/release-pr.yml`.

## Runtime & Verification

- Node version is pinned in `.nvmrc` (Node 24).
- Key checks: `npm run typecheck`, `npm run lint`, `npm test`, `npm run package`, `npm run package:source`, `npm run lint:ext`.
- Do not modify `package-lock.json` unless dependencies change.

## Agent skills

### Issue tracker

GitHub Issues on `wl21st/multithreaded-download-manager` (the fork), via `gh`. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
