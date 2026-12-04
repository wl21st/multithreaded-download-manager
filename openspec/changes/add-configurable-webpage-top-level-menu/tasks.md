# Tasks

## 1. Settings and localization

- [x] 1.1 Extend `addContextMenuToLinkType` in `src/common/settings.ts` with `'downloadDirectly' | 'addPaused' | 'askForOptions' | 'submenu'` (keeping `'downloadDirectly'` as default) and add a normalization helper for persisted values; verify with `npm run typecheck` and a unit check confirming `new Settings().addContextMenuToLinkType === 'downloadDirectly'` and unknown values fall back to `'downloadDirectly'`.
- [x] 1.2 Add English messages (and localized fallbacks where applicable) in `src/_locales/en/messages.cson` (and `src/_locales/zh_CN/messages.cson`) for the `"MDM: $1"` top-level label template, the `submenu` option label, and the updated `addContextMenuToLinkDesc`; verify generated i18n typings and `_locales/*/messages.json` after `npm run build`.

## 2. Webpage menu registration, switching, and dispatch

- [x] 2.1 Update `src/background/webpage-menu.ts` and `src/background/init.ts` so `setupWebpageContextMenu` listens to both `addContextMenuToLink` and `addContextMenuToLinkType`, registers only the active mode's item(s) (`1` top-level item with `"MDM: "` prefix in `downloadDirectly` / `addPaused` / `askForOptions`, or the 6-item `"Download Manager"` tree in `submenu`), removes old webpage menu IDs sequentially on mode changes, and toggles `visible` in place on `addContextMenuToLink` changes; update `tests/unit/webpage-menu.test.ts` to verify default top-level registration, all 4 modes, runtime mode switching without duplicate/orphaned items, and visibility toggling.
- [x] 2.2 Update `updateWebpageMenuForShown` and top-level `onclick` wiring in `src/background/webpage-menu.ts` to enable/disable the active top-level item on `onShown` and route link/selection clicks through `handleWebpageMenuAction` (`download`, `paused`, `options`); verify with `tests/unit/webpage-menu.test.ts` and `tests/integration/webpage-menu-paused-task.test.ts` that top-level `addPaused` issues zero requests before Start and opens the selection picker in `paused` mode.

## 3. Options UI and documentation

- [x] 3.1 Update `src/options/options.pug` to pair `addContextMenuToLink` with `<select data-key='addContextMenuToLinkType'>` containing `downloadDirectly`, `addPaused`, `askForOptions`, and `submenu`, plus the updated `.setting-note`; update Options assertions in `tests/unit/webpage-menu.test.ts` and inspect the built `options.html` to verify the selector and labels render properly.
- [x] 3.2 Update the `## Webpage Context Menu` section in `README.md` to document the default 1-click `MDM:` top-level menu, the 4-mode selector in **Options → Interface**, and selection-picker behavior; verify the documented option names and labels match `src/options/options.pug` and `src/_locales/en/messages.cson`.

## 4. Integration and validation

- [x] 4.1 Run `npm run typecheck`, `npm run build`, and `npm test`, verifying zero TypeScript/build errors and all unit and integration tests passing.
- [ ] 4.2 Run `openspec validate add-configurable-webpage-top-level-menu --strict`, and verify in Firefox (if a browser environment is available) that default `downloadDirectly` shows a single 1-click top-level `"MDM: Download now"` entry without Firefox auto-grouping and runtime switching to `addPaused`, `askForOptions`, and `submenu` updates cleanly.

## Workflow follow-up

- Decide whether to archive `add-webpage-download-submenu` before or alongside archiving `add-configurable-webpage-top-level-menu` once implementation is complete.
