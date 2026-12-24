# Proposal

## Why

"Collapse repeated query suffixes in download URLs" (`normalizeRepeatedQueryUrls`, on by default) normalizes only the incoming URL. The duplicate key function and stored data are never normalized. A history row or restored task saved as `https://a.com/dl?click=1?click=1` (before the fix, while the option was off, or through CSV import) keeps the key `…?click=1?click=1`. So an exact match against a newly submitted, normalized `…?click=1` fails, and a repeat download is allowed. Normalization has to apply to **both** sides of the comparison for exact matching to work.

## What Changes

- **Option ON (default):** every history row stores a **normalized URL key** for its submitted URL and, if one exists, its final URL. Duplicate admission compares the normalized incoming URL with the normalized keys of history rows and retained tasks, using exact equality.
- **Option OFF:** nothing is normalized on either side. The incoming URL and the stored keys are compared raw, as they are today.
- History rows keep their existing exact `urlKey`/`finalUrlKey`, so the option can be switched either way at any time without re-keying.
- A one-time history DB upgrade (v2 → v3) fills in normalized keys for existing rows. New rows, task-sync URL patches, and CSV imports always write both keys.
- Normalizing for matching is silent. The credential-safe warning still fires only when a submitted URL is actually rewritten.

## Capabilities

### New Capabilities

_None._

### Modified Capabilities

- `download-url-admission`: adds the requirement that, while normalization is on, the incoming URL and stored keys are compared in normalized form, so repeated-query variants are duplicates in both directions. While normalization is off, neither side is normalized.

## Impact

- Code: `src/common/repeated-query-url-sanitizer.ts` (pure collapse helper), `src/common/common.ts` (normalized matching keys), `src/common/url-admission.ts` (key mode), `src/background/task.ts` (wiring), `src/background/download-history.ts` (fields, indexes, v3 backfill, lookups), `src/common/download-history.ts` (CSV import).
- Data: an additive IndexedDB upgrade of `download_history` to version 3.
- Tests: existing tests need revising, and new tests are added. See `tasks.md` § Test coverage.
- Depends on the unarchived change `p2-2026-12-21-restore-click-mutated-link-href`.
- No new options or locale strings.
