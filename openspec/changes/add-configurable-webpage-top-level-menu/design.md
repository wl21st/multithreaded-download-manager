# Design

## Context

See `proposal.md` for motivation and `specs/webpage-download-menu/spec.md` for the observable behavior contract.

- `src/background/webpage-menu.ts` currently registers a fixed `"Download Manager"` parent (`WEBPAGE_MENU_IDS.parent = 'link-context-menu'`) with 5 child entries (`download`, `paused`, `options`, `separator`, `manager`), visibility bound to `addContextMenuToLink`, `onShown` enabling/disabling via `updateWebpageMenuForShown`, and click routing via `handleWebpageMenuAction`.
- `src/common/settings.ts` already defines `addContextMenuToLink = true` and `addContextMenuToLinkType = 'downloadDirectly' as 'downloadDirectly' | 'askForOptions'`.
- `src/options/options.ts` binds `[data-key]` `<input>` and `<select>` elements automatically to `remoteSettings`. `src/options/options.pug` already uses `span.input-label > label.contents-label + span + select` for `monitorDownload` + `monitorDownloadType`.
- `src/background/init.ts` calls `setupWebpageContextMenu(...)` and already demonstrates the `menus.remove` + recreate pattern in `recreateContextMenus()` (with `filename-search.ts` using the same pattern).
- Firefox's `browser.menus` API automatically collapses 2 or more matching top-level items from the same extension into an extension-named submenu (`__MSG_extensionName__`), whereas a single matching top-level item appears directly at the top level of the webpage context menu.

## Goals / Non-Goals

**Goals:**
- Provide a 1-click top-level webpage context menu by default (`downloadDirectly`), while also supporting top-level `addPaused`, top-level `askForOptions`, and the full `submenu`.
- Prevent Firefox from auto-grouping webpage items by ensuring only the active mode's menu structure exists in `browser.menus` at any time.
- Reuse existing `handleWebpageMenuAction`, `buildSelectedLinksDialogUrl`, `buildOptionsDialogUrl`, `dialog/create.ts` submission mode handling, and `updateWebpageMenuForShown` without duplicating task creation or selection-picker logic.
- Expose a clean, localized 4-mode selector in Options and keep existing stored settings compatible.

**Non-Goals:**
- Changing `monitorDownloadType` or download monitoring flows.
- Modifying panel/toolbar context menus (`browser_action`, `taskActions`, `filenameSearchMenuItems`).
- Implementing a custom webpage overlay menu or changing Firefox's native extension menu grouping rules.

## Decisions

### 1. Extend `addContextMenuToLinkType` as the 4-mode setting

Expand `Settings.addContextMenuToLinkType` in `src/common/settings.ts`:

```ts
export type WebpageContextMenuType =
	| 'downloadDirectly'
	| 'addPaused'
	| 'askForOptions'
	| 'submenu'
```

Keep the default `'downloadDirectly'`. Normalize any unexpected persisted string via an allowlist helper (falling back to `'downloadDirectly'`) so corrupted or older stored values remain safe.

Alternative considered: introducing a second boolean/enum setting alongside `addContextMenuToLinkType` (e.g. `webpageMenuLayout` + `addContextMenuToLinkType`). Rejected because a single 4-choice selector mirrors how users think ("what happens / what appears when I right-click a link"), avoids conflicting setting combinations (such as choosing `askForOptions` while `submenu` ignores it), and gives pre-existing `'downloadDirectly'` / `'askForOptions'` users seamless backward compatibility.

### 2. Active-mode-only registration with clean swap on mode change

Maintain tracked webpage menu state inside `setupWebpageContextMenu`:
- Top-level modes (`downloadDirectly`, `addPaused`, `askForOptions`) create **one** item (`WEBPAGE_MENU_IDS.topLevel`, e.g. `'link-context-menu-top-level'`), mapped to `WebpageMenuAction` `'download' | 'paused' | 'options'`.
- `'submenu'` mode creates the `'link-context-menu'` parent and its 5 children (`download`, `paused`, `options`, `separator`, `manager`), identical to the existing structure.
- Track the active registered IDs and current root ID:
  - When `addContextMenuToLinkType` changes (and only when the effective mode changes), remove previously registered webpage menu IDs with `menus.remove` (awaiting or queuing updates sequentially to avoid out-of-order `create`/`remove` races if settings toggle rapidly) and create the new mode's item(s) with the current `addContextMenuToLink` visibility.
  - When `addContextMenuToLink` changes, update `{ visible: Boolean(value) }` in place on the active root ID without recreating menu items.

Alternative considered: registering both the top-level item and the submenu parent at startup and toggling `visible` between them. Rejected because Firefox evaluates top-level items dynamically and keeping a second root item registered in the same context risks edge-case grouping or ordering issues across Firefox versions; clean removal on mode change matches `recreateContextMenus()` and `updateFilenameSearchItems()` elsewhere in `src/background/`.

*Note on `tests/helpers/webext-env.ts` and `WebpageMenuDeps`:* `menus.remove` needs to be part of `WebpageMenuDeps['menus']` (optional or required, wired to `browser.menus.remove` in `init.ts`). `tests/helpers/webext-env.ts` already provides `menus.remove` and `recorded.menusRemoveCalls`.

### 3. Concise `MDM: ` top-level title composition

Add a localized format string `contextMenuTopLevel` (`"MDM: $1"`) — or dedicated action label composition — combining the short `MDM: ` prefix with the existing localized action titles:
- `'downloadDirectly'` -> `MDM: Download now` (`contextMenuDownloadNow`)
- `'addPaused'` -> `MDM: Add paused` (`addPaused`)
- `'askForOptions'` -> `MDM: Download options...` (`contextMenuDownloadOptions`)

In `'submenu'` mode, retain `M.contextMenuTitle` (`"Download Manager"`) as the parent label and the existing child labels.

Alternative considered: reusing `M('downloadWith', M.extensionName)` (`"Download with Multithreaded Download Manager"`). Rejected per user preference for a short `MDM` prefix to avoid menu bloat.

### 4. Unified `onShown` and `onclick` dispatch

Update `updateWebpageMenuForShown(info, menus)` to inspect `info.menuIds`:
- Compute `canDownload = info.selectionText !== undefined || isValidProtocolURL(info.linkUrl)`.
- If `info.menuIds` contains `WEBPAGE_MENU_IDS.topLevel`, update `WEBPAGE_MENU_IDS.topLevel` `{ enabled: canDownload }` and call `menus.refresh?.()`.
- If `info.menuIds` contains `WEBPAGE_MENU_IDS.parent`, keep updating the 4 submenu action items (`download`, `paused`, `options` -> `canDownload`, `manager` -> `true`) and call `menus.refresh?.()`.

Reuse `handleWebpageMenuAction(action, info, tab, deps)` unchanged for both top-level clicks and submenu clicks, mapping:
- `'downloadDirectly'` -> `'download'`
- `'addPaused'` -> `'paused'`
- `'askForOptions'` -> `'options'`

### 5. Options UI and localization

In `src/options/options.pug`, render the webpage context-menu setting using the same layout as `monitorDownload`:
- Checkbox `input(type='checkbox' data-key='addContextMenuToLink')`
- `<select data-key='addContextMenuToLinkType'>` with four `<option>` entries:
  - `downloadDirectly` (`contextMenuDownloadNow` or `downloadDirectly`)
  - `addPaused` (`addPaused`)
  - `askForOptions` (`contextMenuDownloadOptions` or `askForOptions`)
  - `submenu` (new locale key e.g. `contextMenuSubmenu`: `"Submenu (all actions)"`)
- Update `addContextMenuToLinkDesc` (and `README.md`) to describe both the default 1-click top-level behavior and the `Submenu` option.

## Risks / Trade-offs

- **Rapid setting updates** → Sequentialize mode-rebuild promises inside `setupWebpageContextMenu` (or ignore stale rebuilds) so rapid changes to `addContextMenuToLinkType` cannot leave duplicate or missing menu entries.
- **Test compatibility** → Existing `tests/unit/webpage-menu.test.ts` asserts `6` initial `menus.create` calls (`parent` + 5 children) and asserts `addContextMenuToLinkType` is absent from `options.pug`. Those assertions reflect the previous always-submenu behavior and must be updated for the new default (`downloadDirectly`) and 4-mode selector.
- **OpenSpec baseline** → `add-webpage-download-submenu` is still unarchived in `openspec/changes/add-webpage-download-submenu/`. Keep this change's `specs/webpage-download-menu/spec.md` self-contained so it works cleanly whether or not `add-webpage-download-submenu` is archived first.
- **Firefox presentation** → Mocked `browser.menus` tests verify API calls (`create`, `update`, `remove`, `refresh`) and action outcomes, while actual top-level vs auto-grouping presentation must be verified in Firefox during validation.

## Migration Plan

1. Update `Settings` type/default (`addContextMenuToLinkType` keeps default `'downloadDirectly'`).
2. Existing users who never changed `addContextMenuToLinkType` (or have `'downloadDirectly'`) immediately get the 1-click `MDM: Download now` top-level item on upgrade; users who had `'askForOptions'` get `MDM: Download options...`; anyone wanting the multi-action submenu selects `Submenu` in Options.
3. No task data or storage migration is needed. Rollback simply restores the previous `webpage-menu.ts` and `options.pug`.
