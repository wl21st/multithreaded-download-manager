# Proposal

## Why

The declared Firefox 67 minimum keeps UI workarounds alive and overstates tested browser coverage. Page scanning still uses an MV2-only API even though modern Firefox exposes the Scripting API to MV2 extensions.

## What Changes

- **BREAKING** Establish a tested desktop baseline of Firefox 153 ESR and current Firefox Release. Update the support matrix and document Android separately from the desktop guarantee.
- Move user-initiated link and media scanning to `browser.scripting.executeScript` and preserve meaningful results for accessible frames.
- Retire the clipboard-based extension-process probe, blank-popup workaround, Firefox 68 custom-element workaround, and obsolete Blob polyfill.
- Adopt maintained Firefox WebExtension typings as needed. Preserve the existing popup, sidebar, and window entry points. Download engine changes remain in the existing work.

## Capabilities

### New Capabilities

- `firefox-desktop-integration` supports the tested desktop baseline, extension windows, and user-initiated page scanning.

### Modified Capabilities

None.

## Impact

Manifest minimum and API permissions, options and panel startup, window handling, link and media extraction, and the maintenance README. This work can ship on MV2 and supplies the browser baseline for the Manifest V3 change.
