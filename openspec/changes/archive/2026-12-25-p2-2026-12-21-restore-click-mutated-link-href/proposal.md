# Proposal

> **Status update (2026-12-25):** The repeated-query collapse in this change was superseded by `2026-12-25-p2-2026-12-23-match-repeated-query-variants-as-duplicates` (#22) and removed from the main spec by `2026-12-25-p2-2026-12-25-remove-ingress-query-sanitization`. Downloads and stored URLs keep the incoming URL. Repeated-query variants match as duplicates through normalized keys (`collapseRepeatedQuerySuffixes`). `RepeatedQueryUrlSanitizer.sanitize` is no longer called at ingress. The DOM `href` restoration in this change still applies.

## Why

When MDM intercepts a webpage link click and prevents browser navigation—either via macOS click-download shortcuts (`plainClickDownload` / `optionClickDownload`) or via cross-platform download monitoring (`monitorDownload` returning `{ cancel: true }` on macOS, Windows, and Linux)—the webpage stays open. On sites whose pointer or click handlers mutate the anchor's `href` in place (for example, appending `?click=1` or `?submit=1`), the mutated `href` sticks in the DOM and compounds on repeat clicks (`dl/1?click=1`, `dl/1?click=1?click=1`, `dl/1?submit=1?submit=1`), defeating duplicate URL detection and polluting tasks and persistent download history with invalid URLs.

## What Changes

- Encapsulate DOM pre-gesture `href` snapshotting, generic (keyword-agnostic) mutation restoration, and credential-safe `console.warn` logging in a dedicated `LinkHrefMutationGuard` class (`src/content/link-href-mutation-guard.ts`).
- Apply `LinkHrefMutationGuard` across **all platforms (macOS, Windows, Linux)**:
  - Synchronously restore click-mutated `href` attributes before background messaging in macOS click-download shortcuts (`src/content/option-click-download.ts`).
  - Register a lightweight cross-platform monitor-restore content script whenever `monitorDownload` is enabled, and restore the clicked anchor's mutated `href` when `src/background/monitor.ts` cancels navigation for that tab/frame.
  - Leave DOM `href` untouched whenever MDM does not cancel navigation (page-cancelled clicks, non-HTTP(S) links, same-page fragments, or disabled features), and tear down all listeners when disabled.
- Encapsulate generic malformed repeated-`?` query suffix sanitization and credential-safe `console.warn` logging in a dedicated `RepeatedQueryUrlSanitizer` class (`src/common/repeated-query-url-sanitizer.ts`), collapsing invalid repeated `?segment?segment` suffixes (such as `dl/1?click=1?click=1?click=1` -> `dl/1?click=1` and `dl/1?submit=1?submit=1` -> `dl/1?submit=1`) at admission ingress across all submission paths and platforms before duplicate checking, task creation, and persistent history storage.
- Add unit, integration, and Firefox Selenium smoke coverage for both dedicated classes and cross-platform flows.

## Capabilities

### New Capabilities

### Modified Capabilities

- `webpage-download-menu`: Require cross-platform DOM `href` restoration (with credential-safe warning logging) whenever click-download shortcuts or download monitoring cancel navigation on a click-mutated link.
- `download-url-admission`: Require generic repeated-`?` query suffix sanitization (with credential-safe warning logging) at URL admission ingress before duplicate matching, task creation, and history persistence.

## Impact

- Content scripts: new `src/content/link-href-mutation-guard.ts` (dedicated `LinkHrefMutationGuard` class), new `src/content/monitor-href-restore.ts` (cross-platform monitor restore listener), and updated `src/content/option-click-download.ts`.
- Common & background modules: new `src/common/repeated-query-url-sanitizer.ts` (dedicated `RepeatedQueryUrlSanitizer` class), updated `src/background/option-click-download.ts`, `src/background/monitor.ts`, and `src/background/task.ts`.
- Tests: new unit tests for both guard/sanitizer classes, updated `tests/unit/option-click-download.test.ts`, `tests/unit/monitor-and-locales.test.ts`, `tests/integration/background-rpc.test.ts`, and `tests/firefox-option-click-download-smoke.py`.
- No manifest permission changes. General options include a default-on setting to collapse repeated query suffixes; turning it off preserves the original query in subsequent downloads and edits.
