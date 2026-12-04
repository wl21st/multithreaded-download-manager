# Design

## Context

`src/manifest.cson` targets Firefox 67. `src/dialog/url-provider.ts` uses `tabs.executeScript` for page scanning. `src/background/open-window.ts` and `src/common/base.ts` share a popup resizing workaround tied to the clipboard-based probe in `src/background/webext-oop.ts`. The storage compatibility path also imports that probe.

## Goals / Non-Goals

Use supported desktop Firefox APIs for UI entry points and scanning. The existing download changes own storage compatibility and the transfer engine. The MV3 change owns toolbar namespace migration and background lifetime.

## Decisions

1. Start with Firefox 153 ESR as the desktop minimum and current Firefox Release as the second test target. The Firefox 67 floor would retain the old UI branches without corresponding runtime evidence. Record Android independently so the desktop floor does not imply Android API parity.
2. Use `scripting.executeScript` on MV2 first, with packaged script files and structured per-frame results. Preserve selected-link handling and distinguish unavailable access from an empty accessible page. Test eligible blank and cross-origin frames because the old `matchAboutBlank` option has no direct replacement on this call. Reuse the existing discovery scripts and define permission handling with the release compliance change.
3. Remove the legacy UI resize path and custom-element self-reference. Decouple panel and dialog startup from the clipboard probe. Delete the probe and Blob polyfill only after their remaining storage consumers are removed through the existing download work. Review the WebExtension declarations against the browser baseline as part of the API changes.

## Risks / Trade-offs

- Some frame results differ after switching APIs → verify selected links, accessible embedded frames, restricted pages, and mixed-access pages.
- Popup sizing varies across operating systems → smoke-test the window and dialog entry points with clipboard access unavailable.

## Migration Plan

Verify the new minimum and UI changes on MV2 before the MV3 test build depends on them. Record the platform coverage in the support matrix.
