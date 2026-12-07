# Design

## Context

See `proposal.md` for motivation and `specs/dialog-bootstrap-performance/spec.md` for observable requirements.

Relevant current structure:
- `src/common/base.i.pug` loads `/common/base.js` as a deferred `<script type="module">` and renders `<body>` without `data-theme` or `customCSS`.
- `src/common/base.ts` awaits `remoteSettings.load(['theme', 'iconColor', 'shortenTabTitle'])`, sets `document.documentElement.dataset.theme`, appends `/common/theme/${theme}.css`, and only then awaits `getCustomCSS()` (`src/common/get-custom-css.ts`), which calls `SimpleStorage.create('etc')` → `indexedDB.open('etc')` on every page load (contending with active `tasks` / `segments` / `files` IndexedDB databases).
- `src/options/custom-css.ts` reads and writes `'customCSS'` directly in `etc` IndexedDB.
- `src/dialog/edit.styl`, `src/dialog/create.styl`, `src/dialog/logs.styl`, `src/panel/panel.styl`, and `src/options/options.styl` use runtime CSS `@import '...css'` directives, which Stylus emits verbatim. `build.js` (`startWatch`) watches and compiles each `.styl` file independently without tracking `.styl` partial imports.
- `src/background/open-window.ts` parses `localStorage.getItem('windowExtents.${pathname}')` twice and runs up to two sequential `browser.windows.update()` calls.

## Goals / Non-Goals

**Goals:**
- Make `Settings` (`browser.storage.local`) the single source of truth for `customCSS` (migrated once from `etc` IndexedDB), eliminating per-open `indexedDB.open('etc')` calls and multi-store write sync.
- Eliminate the light-to-dark FOUC on extension pages via a synchronous `localStorage` paint cache pre-applied in `<head>`.
- Eliminate runtime CSS `@import` waterfalls in `dialog/edit.html` (and sibling pages) without adding `.styl` dependency tracking to `build.js --watch`.
- Reduce `openPopupWindow()` geometry reads and `browser.windows.update()` calls.

**Non-Goals:**
- Changing IndexedDB storage for download tasks (`tasks`, `segments`, `files`).
- Adding a JS bundler (esbuild/webpack); unbundled ES modules over `moz-extension://` add only ~5–15 ms and bundling can be evaluated separately if needed.
- Changing `dialog/edit.html` form field population or `Enter` readiness logic (covered by `fix-edit-dialog-ready-gate-and-fast-render`).

## Decisions

### 1. Move `customCSS` into `Settings` with one-time `etc` IndexedDB migration
- **Decision**:
  - Add `customCSS = ''` (and optionally `customCSSMigrated = false`, or check `customCSS` presence via `browser.storage.local.get('customCSS')` / a migration flag) to `Settings` in `src/common/settings.ts`.
  - During background startup (`src/background/init.ts`, after `localSettings.initialization`), if `customCSSMigrated` is false: open `etc` IndexedDB once (via `getCustomCSS()`), copy any non-empty `'customCSS'` into `localSettings.post({ customCSS, customCSSMigrated: true })` (or just `{ customCSSMigrated: true }` when empty). Wait: if `options/custom-css.ts` opens before background migration finishes, it can fall back to `getCustomCSS()` when `customCSSMigrated` is false.
  - Update `src/options/custom-css.ts` to read/write `remoteSettings` (`customCSS` + `customCSSMigrated: true`) and update `localStorage.setItem('customCSSCache', value)` (removing the key when empty).
  - Update `src/common/base.ts` to load `['theme', 'iconColor', 'shortenTabTitle', 'customCSS']` in **one** `remoteSettings.load(...)` call and never call `indexedDB.open('etc')`.
- **Rationale**: Eliminates triple-store sync complexity while cleanly preserving existing users' custom CSS and permanently removing `indexedDB.open('etc')` from every UI open.
- **Alternative considered**: Keeping `etc` IndexedDB as primary and mirroring writes into `browser.storage.local` + `localStorage`. Rejected as unnecessarily complex now that `Settings` can own `customCSS` directly with a one-time migration.

### 2. Synchronous CSP-compliant pre-paint script in `base.i.pug`
- **Decision**:
  - Add a tiny classic script `src/common/theme-preload.ts` (loaded synchronously in `<head>` of `src/common/base.i.pug` via `<script src="/common/theme-preload.js"></script>` before `<body>` parses). Because `src/common/theme-preload.ts` has no `import`/`export`, `tsc` emits a clean standalone classic script in `dist/common/theme-preload.js` with zero extra build tooling.
  - It reads `localStorage.getItem('themeCache')` and `localStorage.getItem('customCSSCache')` (skipping custom CSS when `<meta name="disable-custom-css" content="1">` or `document.documentElement.dataset.disableCustomCss` is set from `base.i.pug`), sets `document.documentElement.dataset.theme`, and appends `<link id="theme-stylesheet" rel="stylesheet" href="/common/theme/...">` and `<style id="custom-css-style">`.
  - `src/common/base.ts` reconciles against `remoteSettings.load(['theme', 'iconColor', 'shortenTabTitle', 'customCSS'])`, updates the existing `#theme-stylesheet` / `#custom-css-style` elements in place only if values changed, and updates `themeCache` / `customCSSCache` in `localStorage`.
- **Rationale**: MV2 extension CSP (`script-src 'self'`) disallows inline `<script>` tags, and `<script type="module">` defers until after HTML parsing (allowing a white flash in dark mode). A tiny classic `<script>` in `<head>` is CSP-compliant and prevents any dark-mode flash.
- **Alternative considered**: Inline `<script>` in `base.i.pug` (blocked by default extension CSP) or module-only theme injection (leaves a brief white flash before modules load).

### 3. Replace runtime CSS `@import`s with HTML `<link>` tags
- **Decision**: Remove `@import '...css'` from `src/dialog/edit.styl` (and sibling `create.styl`, `logs.styl`, `panel.styl`, `options.styl`) and place the corresponding `<link rel="stylesheet">` tags in `src/common/base.i.pug` (`/common/common.css`) and each `.pug` file (`task-form.css`, `url-provider.css`, `x-tab.css`) in the exact same cascade order, before `<script src="/common/theme-preload.js">` (or ensuring `theme-preload.js` appends theme/custom CSS to `<head>` after page stylesheets so theme & custom CSS overrides retain cascade precedence).
- **Rationale**: HTML `<link>` tags are discovered in parallel by Firefox's preload scanner and require zero changes to `build.js --watch`.

### 4. Consolidate `openPopupWindow()` bounds reading and `windows.update()`
- **Decision**: In `src/background/open-window.ts`, parse `localStorage.getItem(\`windowExtents.${pathname}\`)` at most once when `windowSize === 'remember' || windowPosition === 'remember'`, and combine mismatched `{ width, height, left, top }` fields into a single `await browser.windows.update(id!, patch)` call.
- **Rationale**: Eliminates redundant `JSON.parse` and reduces post-create IPC round-trips from 2 to 1.

## Risks / Trade-offs

- **Cascade order with `<script src="/common/theme-preload.js">` in `<head>`** → `base.i.pug` renders `block head` (which includes page `<link>` tags like `edit.css`) *before* `theme-preload.js`, or `theme-preload.js` appends theme `<link>` / custom `<style>` at the end of `<head>` (or after page links), so `dark.css` and custom CSS always come after `common.css` / `task-form.css` / `edit.css` in CSS cascade order.
- **`theme-preload.ts` must remain module-free** → Ensure `src/common/theme-preload.ts` contains no ES `import`/`export` statements so `tsc` (`"module": "esNext"`) emits plain classic JS without `export {}` or `import`, compatible with `<script src="...">` (non-module).
- **Migration safety for `customCSS`** → Only mark `customCSSMigrated: true` after `SimpleStorage.create('etc')` completes (or fails cleanly when no `etc` DB exists), so existing custom CSS is never silently lost.
