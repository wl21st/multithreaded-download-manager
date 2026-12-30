# Design

> **Status update (2026-12-25):** The repeated-query collapse decisions below (sections 3 and the ingress rationale) were superseded by `2026-12-25-p2-2026-12-23-match-repeated-query-variants-as-duplicates` (#22) and removed from the main spec by `2026-12-25-p2-2026-12-25-remove-ingress-query-sanitization`. Downloads and stored URLs keep the incoming URL. Repeated-query variants match as duplicates through normalized keys (`collapseRepeatedQuerySuffixes`). `RepeatedQueryUrlSanitizer.sanitize` is no longer called at ingress. The DOM `href` restoration decisions still apply.

## Context

See `proposal.md` for motivation and `specs/` for behavioral contracts. Two technical constraints shape this design:

1. **Build pipeline (`build.js` + `tsconfig.json`):** TypeScript compiles directly via `tsc` (`module: esNext`) with no bundler. Background, common, dialog, and panel files load as ES modules, whereas Firefox MV2 content scripts registered via `browser.contentScripts.register({ js: [...] })` execute as classic scripts in an isolated per-frame content-script world.
2. **Cross-platform cancellation paths:**
   - macOS click shortcuts (`src/content/option-click-download.ts`, registered in `src/background/option-click-download.ts` only when `platformOS === 'mac'`) call `event.preventDefault()` synchronously in the content script.
   - Download monitoring (`src/background/monitor.ts`, active on **macOS, Windows, and Linux** when `monitorDownload` is enabled) cancels navigation asynchronously in the background by returning `{ cancel: true }` from `browser.webRequest.onHeadersReceived`, leaving the initiating webpage open with any click-mutated DOM `href`.
   - Links may also arrive already corrupted (e.g., `dl/1?submit=1?submit=1` from a pre-existing tab, context menu, or pasted URL) on any OS.

## Goals / Non-Goals

**Goals:**
- Encapsulate DOM pre-gesture snapshot, generic restoration, and credential-safe warning logging in a dedicated `LinkHrefMutationGuard` class usable by both macOS click shortcuts and cross-platform `monitorDownload`.
- Encapsulate generic repeated-`?` query suffix collapsing and credential-safe warning logging in a dedicated `RepeatedQueryUrlSanitizer` class applied at admission ingress on all platforms.
- Remain 100% keyword-agnostic (no special-casing of `click`, `submit`, or any other parameter name).
- Preserve page-cancelled clicks (`event.preventDefault()`), Shadow DOM links (`composedPath()`), SPA `href` updates between clicks, and valid URLs with distinct nested `?` query values or standard `&` query parameters.

**Non-Goals:**
- Do not enable macOS-specific `plainClickDownload` / `optionClickDownload` UI toggles on Windows/Linux (that UX remains separate; Windows/Linux are covered via cross-platform `monitorDownload` restoration and ingress URL sanitization).
- Do not strip non-deterministic per-click random/timestamp query values (e.g., `?t=Date.now()`).
- Do not block page click handlers in capture phase via `stopImmediatePropagation()`.

## Decisions

### 1. Dedicated DOM class: `LinkHrefMutationGuard` (`src/content/link-href-mutation-guard.ts`)
- **Decision:** Create a standalone classic-script class `LinkHrefMutationGuard` in `src/content/link-href-mutation-guard.ts` (no ES `import`/`export`, exported onto the isolated content-script `globalThis` alongside ambient typing so `tsc` type-checks callers cleanly and `tests/unit/` can load it in VM contexts). Register it ahead of consumer content scripts via `browser.contentScripts.register({ js: [{ file: '/content/link-href-mutation-guard.js' }, { file: '...' }] })`.
- **Behavior:**
  - `attach(doc, win)` / `detach()`: Registers and cleanly tears down capture-phase listeners on `doc` for `pointerdown`, `mousedown`, and `click`, plus cleanup on `pointercancel` and `blur`.
  - Capture logic: On primary-button trusted events, locate the target `<a>`/`<area>` via `composedPath()`. A new gesture captures the element and its current `href`. Later events in the same gesture keep the earliest snapshot.
  - `restoreIfMutated(link, options?)`: Compares the current `href` attribute against the snapshot for `link`. If mutated (either `hadHref` was true and `link.getAttribute('href') !== href`, or `hadHref` was false and `link.hasAttribute('href')`), synchronously restores `setAttribute('href', href)` or `removeAttribute('href')`, invokes the warning logger, and clears the snapshot. Returns whether a mutation was restored.
  - `recordMonitoredClick(link, resolvedUrl)`: Tracks overlapping mutations per link. A new gesture only extends the chain if it started from the previous gesture's post-click attribute. Pending chains expire after 30 seconds of inactivity or on `detach()`.
  - `restoreForMonitoredUrl(cancelledUrl)`: Matches the original request before redirects or query normalization, ignoring only the fragment. It rolls back cancelled clicks from newest to oldest only if the current attribute still matches the latest mutation.
- **Alternatives considered:**
  - *Inline restoration inside `option-click-download.ts`:* Rejected because it mixes DOM mutation guarding with shortcut UI/feedback and cannot be reused by cross-platform `monitorDownload`.
  - *Adding a bundler to `build.js`:* Rejected to keep the existing zero-bundler `tsc` build pipeline simple and predictable.

### 2. Cross-platform `monitorDownload` restoration (`src/content/monitor-href-restore.ts` + `src/background/monitor.ts`)
- **Decision:** Register `['/content/link-href-mutation-guard.js', '/content/monitor-href-restore.js']` across all platforms (`http://*/*`, `https://*/*`, `allFrames: true`) while `S.monitorDownload` is enabled, tearing down registration when disabled.
  - `monitor-href-restore.ts` instantiates `LinkHrefMutationGuard`, tracks non-cancelled clicks where `href` mutated during the gesture, and listens for `{ type: 'mdm-restore-monitored-link-href', url, submittedUrl }` messages from the background script (`sender.id === browser.runtime.id`).
  - In `src/background/monitor.ts`, whenever `monitorDownloadListener` returns `{ cancel: true }` for a valid `tabId >= 0` (direct download creation, duplicate skip, or prompt cancellation/submission), send a best-effort `browser.tabs.sendMessage(tabId, { type: 'mdm-restore-monitored-link-href', url, submittedUrl }, frameId !== undefined ? { frameId } : undefined)` ignoring errors for closed/inaccessible tabs.
- **Rationale:** Covers macOS, Windows, and Linux without calling `event.preventDefault()` on normal navigation links, so ordinary page navigation is completely unaffected while cancelled monitored downloads restore their DOM `href` cleanly.
- **Alternatives considered:**
  - *Blind `setTimeout(0)` restore on every webpage click when `monitorDownload` is on:* Rejected because it could mutate links during SPA/JS navigation that `monitorDownload` never cancelled.

### 3. Dedicated URL sanitizer class: `RepeatedQueryUrlSanitizer` (`src/common/repeated-query-url-sanitizer.ts`)
- **Decision:** Create a standalone, decoupled ES module class `RepeatedQueryUrlSanitizer` in `src/common/repeated-query-url-sanitizer.ts` (following the same decoupled pattern as `DuplicateUrlGuard` in `src/common/url-admission.ts`).
  - `sanitize(rawUrl: string)`:
    1. Parses HTTP(S) URLs via `new URL(rawUrl.trim())`; returns unchanged for non-HTTP(S) or unparseable strings.
    2. Extracts the query body after the leading `?` of `parsed.search` (leaving `#hash` separate).
    3. Splits the query body on `?` into `segments`. If `segments.length < 2`, returns unchanged.
    4. Iteratively collapses **consecutive identical non-empty trailing segments** (from the right: while `segments.length >= 2` and `segments[segments.length - 1]` is non-empty and equals `segments[segments.length - 2]`, pop the duplicate trailing segment).
    5. If any segment was collapsed, rebuilds `parsed.search = '?' + segments.join('?')`, preserves `parsed.hash`, logs a credential-safe warning via the configured logger (default `console.warn`), and returns `{ url: parsed.href, changed: true, removedRepeats }`.
  - Integration at ingress:
    - `normalizeRepeatedQueryUrls` defaults to on. Turning it off bypasses sanitization at admission and monitoring without changing how the content scripts restore links.
    - Apply in `Task.admitTasks` / `Task.isDuplicateUrl` / `Task.editDataAdmitted` (`src/background/task.ts`) on both `submittedUrl` and `url` before passing to `DuplicateUrlGuard`, `Task.create`, or `DownloadHistory`.
    - Apply in `src/background/monitor.ts` when building `paramData` / `completeData` (and before opening the prompt dialog) so the prompt UI and task creation both see the sanitized URL.
    - Apply in `LinkHrefMutationGuard` (or via a lightweight matching helper in content script) only if needed? Keeping the canonical sanitizer in `src/common/repeated-query-url-sanitizer.ts` and running it at background admission + `monitor.ts` covers **every** entry point (`plainClickDownload`, `optionClickDownload`, `monitorDownload`, context menu, create/edit dialogs, and auto-import) with a single source of truth.
- **Rationale:** Guarantees that invalid URLs like `dl/1?click=1?click=1?click=1` or `dl/1?submit=1?submit=1` are collapsed to `dl/1?click=1` / `dl/1?submit=1` before any download request, duplicate comparison, or history write—even if the link was already corrupted before MDM loaded—while leaving legitimate nested `?` redirect URLs (`?next=https://cdn.example/f?a=1`) and `&` parameters completely untouched.

### 4. Credential-safe warning logging
- **Decision:** Both `LinkHrefMutationGuard` and `RepeatedQueryUrlSanitizer` emit structured `console.warn(...)` messages that sanitize any logged URL via a helper stripping `username`/`password` (userinfo) before logging (e.g., `[MDM] Restored click-mutated link href ...` and `[MDM] Collapsed repeated query suffix in URL ...`).
- **Rationale:** Gives clear developer/user diagnostics in Browser Console / Web Console without leaking HTTP basic-auth credentials in URLs.

## Risks / Trade-offs

- **Monitored download fast double-click before `onHeadersReceived` fires** -> If a user clicks a slow-responding server link twice before `onHeadersReceived` returns `{ cancel: true }`, Click 2 may briefly see `1?submit=1?submit=1` before Layer 1 receives the tab restore message; Layer 2 (`RepeatedQueryUrlSanitizer`) catches it immediately at ingress, collapses it to `1?submit=1`, logs a warning, and `DuplicateUrlGuard` blocks it as a duplicate.
- **Page handler mutating `href` asynchronously after `click` completes** -> Out of scope for synchronous DOM capture; if it produces repeated `?seg?seg`, Layer 2 still collapses it at admission.
- **Sites appending non-deterministic random tokens (`?t=Date.now()`)** -> Layer 1 still restores DOM `href` cleanly so mutations don't compound, while distinct random values remain intentionally uncollapsed by Layer 2 to avoid breaking dynamic links.
