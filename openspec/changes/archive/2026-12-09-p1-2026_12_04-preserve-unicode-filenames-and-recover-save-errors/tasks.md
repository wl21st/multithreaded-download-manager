# Tasks

## 1. Decoding and provenance

- [x] 1.1 Implement strict, parameter-order-independent Content-Disposition parsing, quoted escapes, RFC 2047 B/Q and configured legacy decoding with provenance; verify multilingual, malformed, fallback, and literal-percent unit cases.

## 2. Export-safe filenames

- [x] 2.1 Separate original template results from export names, prevent untrusted separator injection/double decoding, and implement Firefox/platform validation, grapheme-safe length budgets, stable truncation and safe fallback; verify Unicode, traversal, reserved names, normalization and collision unit cases.

## 3. Retained-content save recovery

- [x] 3.1 Persist completed-byte readiness, route Start to a single owned finalization, preserve bytes on failed saves/reload and restrict recovery edits; verify rename/retry with zero new payload requests, non-range/unknown-size transfers, concurrent starts and reset/remove integration cases.
- [x] 3.2 Bound filename-only automatic repair/fallback, reuse the same Blob URL and destination policy, and prevent fallback on operational errors; verify classified rejection, exhausted fallback, cancellation, disk-full, permission and unavailable-drive integration cases.

## 4. User diagnostics and documentation

- [x] 4.1 Add escaped private filename diagnostics, actionable save recovery UI text and English/zh_CN/zh_TW messages; verify new key/placeholder parity, localized priority and English fallback, and document recovery and backend limits.

## 5. System verification

- [x] 5.1 Run the complete npm test suite, explicit TypeScript and production build checks and strict OpenSpec validation; perform isolated live Firefox Unicode export/collision/recovery checks and record exact version/results and native-backend applicability.
