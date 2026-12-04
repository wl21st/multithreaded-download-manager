# Design

## Context

See proposal.md for motivation and specs/download-filenames/spec.md for behavior. The current backend assembles IndexedDB chunks into a Blob and exports through Firefox downloads. Content-Disposition parsing returns only a string; templates decode it again. Save failures enter the generic failed state; non-resumable cleanup can reset the stored bytes. The existing Edit dialog and Start action can support recovery without adding another task state.

The new Node test harness supports controlled downloads and a local HTTP range server. Firefox is installed for isolated runtime verification. There is no native destination backend in this repository.

## Goals / Non-Goals

**Goals:** Separate provenance, original name, export validation, and finalization ownership while preserving existing templates and storage. Make completed-byte retention persistent and independently testable for range and non-range transfers.

**Non-Goals:** Native helper, new filesystem backend, destination selection, general lifecycle redesign, and translation services. Future backends must supply their own validation policy and reuse the fidelity contract.

## Decisions

1. Add structured decoded filename metadata with string compatibility wrappers. Parameter scanning respects quoted escapes and ignores unknown parameters. Strict TextDecoder handles declared and configured legacy bytes; already-Unicode strings bypass byte conversion. Extended parameters win only on successful decoding. URL segments decode once; header metadata records decoding and is never decoded again by templates. This avoids both lossy filtering and double decoding without changing all existing callers at once.

2. Keep template literals as the only implicit directory syntax; explicit *url* and *referer* keep their existing path projection, but percent-decoded separators inside each URL segment become underscores. Header names and text expressions replace separators before expansion. Resolve an original template result separately from its export-safe result and retain both.

3. Centralize Firefox export policy. Preserve compatible Unicode, especially U+3000 inside components; repair controls, format characters, percent signs, extension whitespace, reserved names and platform-specific incompatibilities. Use Firefox sanitizer behavior as evidence, with conservative length budgets: 230 UTF-8 bytes per component (and UTF-16 limit on Windows), 240 UTF-16 relative path units on Windows and 3800 UTF-8 bytes elsewhere. These are relative export budgets, not a claim about an unknown absolute destination path. Reserve suffix space, keep safe extensions, and use a stable hash when truncating. Unicode categories are generated from Python Unicode data as explicit ranges so Firefox 67 can parse the output without Unicode property escapes. Grapheme segmentation uses Intl.Segmenter where available with a conservative combining-mark and Hangul fallback for older supported Firefox. Browser conflictAction uniquify owns filesystem normalization and collision handling; never normalize names in the extension.

4. Final export tries the validated Unicode name, then a distinct minimal repair if needed, then one ASCII alternative from a usable header fallback or deterministic download-<id> plus safe extension. Preserve the relative directory prefix during recovery. Only explicit filename validation errors and FILE_NAME_TOO_LONG qualify; all other save failures stop automatic retries. A single Blob URL is reused, with no second staging copy or destination-policy changes.

5. Add persisted finalizationReady after chunks are flushed and fully persisted, recording actual total size even when the server omitted it. Failed saves retain this flag and bytes. Start routes directly to finalization before network scheduling, and a shared promise prevents duplicate finalizations. Restored tasks reconstruct finished chunks when the flag is present. Name edits during retained-content recovery are allowed, while payload URL/referrer/checksum/network changes are ignored until explicit Reset. Remove invalidates in-flight save ownership; Reset is disallowed during saving and clears readiness afterward. Successful cleanup clears readiness when content is discarded.

6. Provide filename-specific errors plus save-error recovery guidance. Log bounded, escaped filename components/code points, metadata, backend, and candidate attempt; never log raw backend errors that might include URLs or credentials in these diagnostics. Keep full diagnostic details in task logs and original names in task data. Existing English fallback remains browser-managed. Supply new English, zh_CN, and zh_TW messages and extend tests to distinguish existing catalog gaps from new message requirements.

## Risks / Trade-offs

- Firefox validation differs across versions → conservative policy plus actual isolated Firefox export tests, documenting the tested version.
- Browser destination absolute path is opaque → relative limits and classified save recovery; do not invent native path guarantees.
- IndexedDB/browser shutdown can interrupt persistence → publish readiness only after persistence completes; tests cover task reload and retained content.
- Grapheme support on older browsers → conservative grouping may shorten unusually long clusters more than necessary, but never split them.
- Existing raw byte strings overlap valid Latin-1 Unicode → preserve already readable Unicode unless strict configured byte decoding succeeds; no replacement-filled result is accepted.

## Migration Plan

Fields are optional, so existing tasks retain legacy behavior and acquire metadata/readiness during normal processing. New failed saves survive reload with retained bytes. Rollback requires keeping failed-save bytes until the user explicitly resets/removes or re-exports them; do not delete retained content as part of deployment. No database schema change or new dependency is needed.

## Evidence

- Firefox downloads validation: https://github.com/mozilla-firefox/firefox/blob/main/toolkit/components/extensions/parent/ext-downloads.js
- Firefox filename sanitizer: https://github.com/mozilla-firefox/firefox/blob/main/uriloader/exthandler/nsExternalHelperAppService.cpp
- Header selection and filename safety: https://www.rfc-editor.org/rfc/rfc6266.html#section-4.3
