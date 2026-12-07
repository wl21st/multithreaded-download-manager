# Tasks

## 1. Settings-Backed Custom CSS & Legacy Migration

- [x] 1.1 Add `customCSS` and `customCSSMigrated` to `Settings` in `src/common/settings.ts`, implement one-time migration from `etc` IndexedDB in `src/background/init.ts` (falling back in `src/options/custom-css.ts` if opened before migration finishes), and update `src/options/custom-css.ts` to read/save via `remoteSettings` and update `localStorage` (`customCSSCache`); verify with unit tests covering fresh cache, saving/clearing CSS, and one-time legacy `etc` IDB migration without subsequent IDB opens.

## 2. Synchronous Theme/Custom-CSS Preload & Parallel Stylesheets

- [x] 2.1 Add a module-free `src/common/theme-preload.ts` loaded via `<script src="/common/theme-preload.js">` at the end of `<head>` in `src/common/base.i.pug` (respecting `disableCustomCSS` on `<html>`), and update `src/common/base.ts` to load `['theme', 'iconColor', 'shortenTabTitle', 'customCSS']` in one `remoteSettings.load(...)` call, reconcile `#theme-stylesheet` / `#custom-css-style`, and never call `indexedDB.open('etc')`; verify in `npm test` and Firefox dark-theme smoke checks (`tests/firefox-edit-dialog-smoke.py`).
- [x] 2.2 Remove runtime `@import '...css'` rules from `src/dialog/edit.styl` (and sibling `create.styl`, `logs.styl`, `panel.styl`, `options.styl`) and emit equivalent `<link rel="stylesheet">` tags in `src/common/base.i.pug` and page `.pug` templates in preserved cascade order before `theme-preload.js`; verify `npm run build` produces `@import`-free CSS in `dist/` and `tests/unit/build.test.ts` passes.

## 3. Popup Window Geometry Consolidation & End-to-End Verification

- [x] 3.1 Update `openPopupWindow()` in `src/background/open-window.ts` to parse `windowExtents` once and coalesce size/position corrections into a single `browser.windows.update()` call; verify via unit tests in `tests/unit/`.
- [x] 3.2 Run `npm run check` (`npm run typecheck && npm test && npm run build`) and `uv run --with selenium python tests/firefox-edit-dialog-smoke.py` and confirm clean passes across light and dark themes.
