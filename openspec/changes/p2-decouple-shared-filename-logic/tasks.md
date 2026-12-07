# Tasks

## 1. Remove the shared-to-background filename dependency

- [ ] 1.1 Add characterization tests for filename sanitization across supported OS cases and representative Unicode/path-boundary inputs; verify current outputs are captured before moving implementation.
- [ ] 1.2 Move the shared platform type and sanitization implementation to a neutral common module and update imports; verify existing filename and destination tests pass without changing expected outputs.
- [ ] 1.3 Keep browser-download error diagnostics and fallback naming in the background layer; verify background filename recovery tests still pass and common modules no longer import background runtime code.

## 2. Share edit-context fallback loading

- [ ] 2.1 Extract the common settings/platform/fallback-encoding resolver and update standalone-dialog and panel-modal callers; verify panel caching and invalidation remain owned by the panel.
- [ ] 2.2 Add or update tests for both dialog and panel context loading, including fallback behavior; verify existing dialog bootstrap and panel modal tests pass.

## 3. Integration verification

- [ ] 3.1 Run `npm run check` and verify filename outputs, persisted settings, and dialog/panel behavior remain unchanged.
