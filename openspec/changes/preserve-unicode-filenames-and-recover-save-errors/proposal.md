# Proposal

## Why

The user reported three final-save failures on December 3, 2026: `filename must not contain illegal characters`. Filename decoding can lose CJK characters, and sanitization differs from Firefox's validation; failure occurs after transferring the payload and provides no rejected-name diagnostics or focused recovery.

## What Changes

- Preserve valid Chinese, Japanese, Korean, supplementary ideographs, combining sequences, fullwidth punctuation, and internal ideographic spaces. Keep the original name separately from the filesystem name; avoid blanket ASCII conversion, transliteration, Simplified/Traditional conversion, or compatibility normalization.
- Parse Content-Disposition parameters independently of order and unknown parameters, including quoted escapes. Prefer a successfully decoded `filename*`; retain a usable `filename` when the extended value is invalid. Keep decoding provenance so literal percent escapes are not repeatedly decoded into separators.
- Preserve already decoded Unicode. Decode actual byte sequences strictly with their declared encoding, with configured legacy compatibility for GB18030/GBK, Big5, Shift_JIS, and EUC-KR where supported. Never silently filter out characters outside a byte range or accept replacement-filled decoding as successful fidelity.
- Validate each filename component against the active storage backend. Repair only incompatible characters, formatting/control characters, reserved names, and unsafe separators; preserve all other Unicode. Apply component/path length limits in the backend's units without splitting Unicode sequences, reserve space for collision/partial suffixes, and retain a safe extension. Distinguish intentional template subfolders from untrusted server filename text.
- Use a valid Unicode candidate first, then minimal Unicode-preserving repair. Use a usable ASCII/English candidate or deterministic `download-<task-id>` only when a meaningful usable name cannot be retained or a classified filename rejection persists. Explain fallback and retain the original name. Never fall back on cancellation, disk-full, permission, or unavailable-drive failures.
- Preserve completed bytes on naming failure and allow editing the name and retrying finalization without fetching the payload again. Bound automatic retries and prevent concurrent duplicate finalizations. Naming recovery must not switch drives or create a full second staging copy.
- Report a specific filename/save error, escaped rejected components and relevant Unicode code points, filename source/encoding, backend, and attempted repair. Exclude credentials and full request URLs; surface actionable recovery instead of only an unknown error.
- Keep UI localization independent of filename handling: available localized messages take priority and missing messages use English. Preserve `default_locale: en`; verify fallback and placeholder parity rather than replacing CJK translations. New diagnostics need English defaults and available CJK translations.
- Out of scope: translating arbitrary downloaded titles into English, adding a translation service, implementing the native helper, or changing shared connection budgets.

## Capabilities

### New Capabilities

- `download-filenames`: Unicode-preserving filename selection, source-aware decoding, backend validation, fallback, diagnostics, and retrying finalization from retained bytes.

### Modified Capabilities

None. The project has no main capability specs. Coordinate with the pending `download-destination`, `direct-file-storage`, and `download-task-lifecycle` changes without duplicating their confinement, durability, or operation-ownership requirements.

## Impact

Priority P1. This can improve the legacy Firefox export path independently of the native-helper architecture decision; the direct-storage change must reuse the fidelity contract with filesystem-specific validation. Affected areas include `src/background/content-disposition.ts:7-102`, `filename-template.ts:9-82`, `multithreaded-task.ts:498-543`, task editing/retry UI, and locale catalogs.

Read-only in-memory probes of the current TypeScript, with default filename settings and stubbed platform/document APIs, reproduced: RFC2047 Q encoding returning `Q`; an unknown parameter before `filename*` preventing detection; malformed `filename*` overriding `backup.zip` with `UTF-8''%ZZ`; and a synthetic already-Unicode header name `中文_日本語_한글.zip` becoming `__.zip`. UTF-8 and GB18030 extended names decoded successfully in simple cases. These are controlled probes, not reproductions of the user's actual server or live Firefox failures.

The current resolver retains U+200B and U+202E, single U+00A0, and whitespace inside an extension, although current Firefox sanitizes these; it also collapses two internal U+3000 spaces into ASCII. The Firefox downloads implementation rejects any component changed by its sanitizer. Sources: [Firefox download validation](https://github.com/mozilla-firefox/firefox/blob/main/toolkit/components/extensions/parent/ext-downloads.js), [filename sanitizer](https://github.com/mozilla-firefox/firefox/blob/main/uriloader/exthandler/nsExternalHelperAppService.cpp), and [RFC 6266](https://www.rfc-editor.org/rfc/rfc6266.html#section-4.3). Exact user-case attribution still needs the rejected filename, OS, and browser version.

Locale inventory found 211 English keys, all present in zh_CN, and 78 in zh_TW with 133 using default fallback. There are no Japanese or Korean catalogs. English fallback is already configured; catalog completeness is distinct from filename fidelity.

Acceptance coverage must include Chinese/Japanese/Korean and mixed-script names, supplementary CJK, decomposed Hangul and combining marks, ideographic spaces and fullwidth punctuation, encoded and legacy headers, quoted/unknown parameters, malformed encoding, literal percent sequences, hidden formatting characters, traversal, reserved names, long multibyte components, normalization/collision behavior, and successful rename/retry with zero new payload requests. Include a live Firefox export check and native-filesystem cases when that backend exists. Specs, design, and tasks remain to be written before implementation.
