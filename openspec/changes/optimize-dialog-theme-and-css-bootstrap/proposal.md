# Proposal

## Why

Extension dialogs and popups (especially `dialog/edit.html`) display in multiple visual stages and can stall under active download I/O because every page load waits asynchronously on `browser.storage.local` to inject the theme stylesheet (causing a light-to-dark flash), opens IndexedDB (`etc`) via `SimpleStorage.create('etc')` just to check for `customCSS` (contending with active `tasks` / `segments` / `files` IndexedDB writes), fetches nested CSS via runtime `@import` rules, and performs redundant popup window resize/reposition IPCs.

## What Changes

- Move `customCSS` storage into `Settings` (`browser.storage.local`) with a one-time migration from legacy `etc` IndexedDB, removing `indexedDB.open('etc')` from routine dialog, panel, and options page opens without maintaining multi-store sync.
- Cache `theme` and `customCSS` in `localStorage` as a lightweight paint cache and pre-apply them synchronously in `<head>` via a tiny CSP-compliant script before body paint, then reconcile in `src/common/base.ts` from a single `remoteSettings.load(...)` batch.
- Eliminate sequential CSS `@import` round-trips in `src/dialog/edit.styl` (and sibling page stylesheets) by listing shared `<link rel="stylesheet">` tags directly in `.pug` templates in preserved cascade order.
- Streamline `openPopupWindow()` in `src/background/open-window.ts` to read `windowExtents` from `localStorage` once and coalesce size/position corrections into a single `browser.windows.update()` call.

## Capabilities

### New Capabilities
- `dialog-bootstrap-performance`: `Settings`-backed `customCSS` with one-time legacy IndexedDB migration, synchronous `localStorage` theme/custom-CSS pre-paint, parallel CSS `<link>` loading, and consolidated popup window geometry updates.

### Modified Capabilities
<!-- None in openspec/specs/. -->

## Impact

- Targets `src/common/settings.ts`, `src/common/base.i.pug`, `src/common/base.ts`, `src/common/theme-preload.ts` (new), `src/common/get-custom-css.ts`, `src/options/custom-css.ts`, `src/background/init.ts`, `src/background/background.ts`, `src/dialog/edit.styl` / `edit.pug` (plus sibling `.styl` / `.pug` files), and `src/background/open-window.ts`.
- Preserves legacy `etc` IndexedDB user CSS via one-time migration and keeps `build.js --watch` and existing unit/integration tests working cleanly.
