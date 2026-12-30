# Tasks

## 1. Remove the shared-to-background filename dependency

- [x] 1.1 Add characterization tests for filename sanitization across supported OS cases and representative Unicode/path-boundary inputs; verify current outputs are captured before moving implementation. Verified: `tests/unit/filename-sanitize.test.ts` pins 144 outputs (4 OS values times 36 inputs, including Unicode, control, device-name, traversal, and over-budget paths) in `tests/fixtures/filename-sanitize-golden.json`, captured from the pre-move code.
- [x] 1.2 Move the shared platform type and sanitization implementation to a neutral common module and update imports; verify existing filename and destination tests pass without changing expected outputs. Verified: `src/common/filename-sanitize.ts` owns `FilenameOS` and `sanitizeFilenamePath`. All importers now use it, and the 23 filename template tests and the 144 golden outputs pass unchanged.
- [x] 1.3 Keep browser-download error diagnostics and fallback naming in the background layer; verify background filename recovery tests still pass and common modules no longer import background runtime code. Verified: `src/background/filename.ts` keeps `fallbackFilename`, `isFilenameRejection`, `filenameDiagnostic`, and `escapeFilenameControls`. No `src/common` module imports `src/background` at runtime; the only remaining reference is the type-only `import('../background/background')` in `src/common/common.ts`.

## 2. Share edit-context fallback loading

- [x] 2.1 Extract the common settings/platform/fallback-encoding resolver and update standalone-dialog and panel-modal callers; verify panel caching and invalidation remain owned by the panel. Verified: `src/common/edit-context.ts` exports `loadEditFallbackContext`. The dialog (`src/dialog/edit.ts`) keeps its task lookup and key list, and the panel (`src/panel/edit-modal.ts`) keeps its preload cache and storage-change invalidation.
- [x] 2.2 Add or update tests for both dialog and panel context loading, including fallback behavior; verify existing dialog bootstrap and panel modal tests pass. Verified: `tests/unit/edit-context.test.ts` covers the no-legacy path, the background fallback, an explicit encoding, a failed fallback lookup, and failed storage and platform lookups. The existing dialog and panel tests pass in `npm test`.

## 3. Integration verification

- [x] 3.1 Run `npm run check` and verify filename outputs, persisted settings, and dialog/panel behavior remain unchanged. Verified: `npm run check` passes with 402 tests. Firefox smokes pass for filename export (`firefox-filename-smoke.py`), the edit dialog (`firefox-edit-dialog-smoke.py`), and panel selection (`firefox-panel-selection-smoke.py`).
