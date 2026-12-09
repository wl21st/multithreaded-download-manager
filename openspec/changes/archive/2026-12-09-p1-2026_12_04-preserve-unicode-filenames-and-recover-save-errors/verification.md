# Verification — 2026-12-03

Implementation is complete. The change remains open for review; it has not been archived.

## Automated checks

- `npm test`: **72 passed**, 0 failed, 0 skipped across 27 suites; process exited normally.
- `./node_modules/.bin/tsc --noEmit`: passed.
- `node build`: passed; unpacked extension rebuilt in `dist/`.
- `openspec validate preserve-unicode-filenames-and-recover-save-errors --strict`: passed.
- `git -c core.whitespace=cr-at-eol diff --check`: passed. The override accounts for existing CRLF source files, whose line endings were preserved.

Unit/integration coverage includes strict UTF-8 and declared East Asian legacy decoding, malformed/unknown header parameters, quoted escapes, RFC 2047 B/Q, Unicode preservation, literal percent sequences, source provenance, separator confinement, platform restrictions, long multibyte names and paths, complete grapheme boundaries, normalization distinctions, and safe filename fallback. Older-browser tests force missing Intl.Segmenter and unsupported Unicode-property regex behavior. Checksum failures retain their existing editable checksum behavior.

Storage/task tests exercise non-resumable and unknown-length transfers, failed-save reload from actual fake-IndexedDB content, name-only recovery edits, concurrent starts, Reset/Remove, one ASCII fallback maximum, same-Blob/destination reuse, and no fallback on operational failures. HTTP request counts and byte comparisons verify that final-save retries do not fetch payloads again.

## Live Firefox

Command: `uv run --with selenium python tests/firefox-filename-smoke.py --output /tmp/mdm-firefox-filename-results.json`

Firefox **161.0.1** on this macOS host used an isolated temporary profile, extension copy, local HTTP server and download folder. The test closed its sessions and removed its temporary files. Raw escaped results are in [firefox-results.json](firefox-results.json).

- Eight successful exports, each verified against the original 1,024 bytes: mixed CJK; supplementary ideograph, decomposed Hangul, combining accent, internal U+3000 spaces and fullwidth punctuation; hidden formatting/extension-space repair; Firefox-protected extension repair; long CJK truncation; canonically equivalent composed/decomposed names; and an identical-name collision.
- Composed/decomposed names and duplicate names produced separate files through Firefox uniquify, without extension normalization or overwriting.
- An actual destination failure was induced by placing a regular file where the target parent directory was needed. The task retained all 1,024 bytes. Its Edit dialog showed recovery guidance, allowed filename editing and kept the payload URL read-only. Rename and two concurrent starts saved the correct bytes, with **zero new payload requests**.
- Actual browser.i18n lookup used zh_CN and zh_TW translations ahead of English. A missing French recovery message fell back to English. Only locale availability was mocked in each temporary profile using Mozilla's locale-switching test API; no language packs or user-profile settings were changed.

## Limits and applicability

- Actual runtime export was verified on macOS Firefox 161.0.1. Windows/Android/Linux validation policies and the Firefox 67 compatibility fallbacks have automated coverage, not a live run on those systems or that older browser.
- The separate native-storage backend is not implemented in this checkout, so native-helper/filesystem-backend tests are not applicable. Firefox exported to the host filesystem, including its normalization/collision behavior.
- Relative path limits reserve suffix headroom; the browser-selected absolute destination is opaque. Paths that cannot fit without losing safe extension budgets fail rather than looping or changing destination.
- Selenium emits an install_addon deprecation warning; Node emits the existing experimental-localStorage warning. Neither caused a failure.

## Source references

- [Firefox download validation](https://github.com/mozilla-firefox/firefox/blob/main/toolkit/components/extensions/parent/ext-downloads.js)
- [Firefox sanitizer](https://github.com/mozilla-firefox/firefox/blob/main/uriloader/exthandler/nsExternalHelperAppService.cpp)
- [DownloadPaths validation flags](https://github.com/mozilla-firefox/firefox/blob/main/toolkit/components/downloads/DownloadPaths.sys.mjs)
- [RFC 6266 filename handling](https://www.rfc-editor.org/rfc/rfc6266.html#section-4.3)
- [Mozilla locale-switching tests](https://firefox-source-docs.mozilla.org/intl/locale.html#testing-locale-switching)
- [Firefox 78 regex compatibility](https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/78)

Unicode category fallbacks are generated in `src/common/filename-unicode.ts` (Unicode 15.1.0) with `uv run --python 3.13 python scripts/generate-filename-unicode.py`. Modern engines use their own category data through dynamically constructed regexes; older engines use the explicit ranges without parsing unsupported property-escape literals.
