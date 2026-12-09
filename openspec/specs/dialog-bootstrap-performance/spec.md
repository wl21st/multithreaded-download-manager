# dialog-bootstrap-performance Specification

## Purpose

Defines fast, IndexedDB-free theme and custom CSS bootstrap behavior (`Settings`-backed with one-time legacy migration and synchronous pre-paint caching), single-hop stylesheet loading, and consolidated popup window geometry updates for extension dialogs and popups.

## Requirements

### Requirement: Custom CSS is persisted in extension Settings with one-time legacy IndexedDB migration
The system MUST persist user custom CSS in extension `Settings` (`browser.storage.local`) and perform at most a one-time migration from the legacy `etc` IndexedDB store so routine dialog, panel, and options opens never open `etc` IndexedDB.

#### Scenario: Dialog opens while downloads are actively writing to IndexedDB
- **WHEN** the Edit Task dialog opens while download tasks are actively writing to storage
- **THEN** the dialog resolves its theme and custom CSS from fast settings/cache without opening the `etc` IndexedDB database

#### Scenario: Legacy user has custom CSS stored in `etc` IndexedDB
- **WHEN** the extension runs with legacy `customCSS` present in `etc` IndexedDB and not yet migrated into `Settings`
- **THEN** the system copies that custom CSS into `Settings` once so subsequent page opens apply it without opening `etc` IndexedDB

#### Scenario: User saves or clears custom CSS in options
- **WHEN** the user saves updated or empty custom CSS in the custom CSS editor
- **THEN** `Settings` and the fast paint cache are updated immediately and subsequent dialog opens apply the updated CSS or stop applying cleared CSS

### Requirement: Cached theme and custom CSS apply before first body paint
Extension pages MUST pre-apply the last-known theme and custom CSS synchronously from `localStorage` cache before body rendering (except pages that opt out of custom CSS), and reconcile asynchronously with `Settings` if the persisted values changed.

#### Scenario: Opening Edit Task dialog with dark theme already active
- **WHEN** dark theme is enabled and cached, and the user opens the Edit Task dialog
- **THEN** `data-theme="dark"` and the dark theme stylesheet apply before initial body paint without a light-to-dark flash

#### Scenario: Theme or custom CSS setting changes outside the dialog
- **WHEN** persisted `Settings` differ from the `localStorage` paint cache
- **THEN** the page updates `data-theme`, the theme stylesheet, and the custom `<style>` element to match `Settings` and refreshes the cache

### Requirement: Dialog stylesheets load without sequential CSS `@import` waterfalls
Extension UI pages MUST reference shared stylesheets via parallel HTML `<link>` tags (or build-inlined styles) rather than nested runtime CSS `@import` chains.

#### Scenario: Inspecting built dialog assets
- **WHEN** `npm run build` produces `dist/dialog/edit.css` and `dist/dialog/edit.html`
- **THEN** `edit.css` contains no runtime `@import` directives and `edit.html` loads its stylesheets in preserved cascade order

### Requirement: Popup window creation avoids redundant geometry reads and updates
Opening a popup window MUST read remembered window bounds at most once and issue at most one window geometry update when actual window bounds differ from requested bounds.

#### Scenario: Popup window adjusts size or position after creation
- **WHEN** the browser creates a popup window whose initial width/height or left/top differs from the requested values
- **THEN** the extension corrects the window geometry in a single update call rather than two sequential update calls
