# Proposal

## Why

"Collapse repeated query suffixes in download URLs" (`normalizeRepeatedQueryUrls`, on by default) currently rewrites only the incoming URL on ingress. That has two bugs:

1. It alters the URL actually used to download and stored on the task for pause/resume, instead of using the original incoming URL.
2. The duplicate key function and stored data are never normalized. A history row or restored task saved as `https://a.com/dl?click=1?click=1` (before the fix, while the option was off, or through CSV import) keeps the key `…?click=1?click=1`. So an exact match against a newly submitted, normalized `…?click=1` fails, and a repeat download is allowed.

Normalization must apply **only to duplicate-matching keys on both sides**, never to the URL used for downloading or persisted on tasks for pause/resume.

## What Changes

- **Always use and persist the original incoming URL in both the current queue and the history DB (both ON and OFF):**
  - **Current queue (`TaskData`):** `submittedUrl` is the dedicated, un-normalized field for the original incoming URL (always populated on task creation and never rewritten by repeated-query normalization, persisted across pause/resume and restore). `TaskData.url` initializes to that same raw incoming URL so `MultithreadedTask.createConnection` always downloads from the original incoming URL (a redirect may still update `url` to `info.finalURL` for post-redirect range requests while `submittedUrl` keeps the original incoming URL).
  - **History DB (`DownloadHistoryEntry`):** `url` (sourced from `data.submittedUrl ?? data.url`) stores the original incoming URL and `urlKey` stores its raw key, while `finalUrl` / `finalUrlKey` store a distinct post-redirect URL if one occurred.
  - Remove ingress URL rewriting from `Task.admitTasks`, `Task.isDuplicateUrl`, `Task.editDataAdmitted`, and `src/background/monitor.ts`.
- **Option ON (default):** every history row stores a **normalized URL key** for its submitted URL and, if one exists, its final URL. Duplicate admission compares the normalized incoming URL key with the normalized keys of history rows and retained tasks, using exact equality.
- **Option OFF:** nothing is normalized on either side. The incoming URL key and the stored keys are compared raw.
- History rows keep their existing exact `urlKey`/`finalUrlKey`, so the option can be switched either way at any time without re-keying.
- A one-time history DB upgrade (v2 → v3) fills in normalized keys for existing rows. New rows, task-sync URL patches, and CSV imports always write both keys.
- Normalizing for matching is silent; no submitted URL is rewritten.

## Capabilities

### New Capabilities

_None._

### Modified Capabilities

- `download-url-admission`: requires that the original incoming URL is always preserved for downloads and task persistence (including pause/resume) regardless of whether normalization is enabled. While normalization is on, the incoming URL and stored keys are compared in normalized form, so repeated-query variants are duplicates in both directions. While normalization is off, neither side is normalized.

## Impact

- Code: `src/common/repeated-query-url-sanitizer.ts` (pure collapse helper), `src/common/common.ts` (normalized matching keys), `src/common/url-admission.ts` (key mode), `src/background/task.ts` (remove ingress URL rewriting; wire key mode), `src/background/monitor.ts` (remove ingress URL rewriting), `src/background/download-history.ts` (fields, indexes, v3 backfill, lookups), `src/common/download-history.ts` (CSV import).
- Data: an additive IndexedDB upgrade of `download_history` to version 3.
- Tests: existing tests need revising, and new tests are added. See `tasks.md` § Test coverage.
- Depends on the unarchived change `p2-2026-12-21-restore-click-mutated-link-href`.
- No new options or locale strings.
