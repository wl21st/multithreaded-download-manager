# about-changelog Specification

## Purpose

Provides an Options About tab where users can inspect the installed extension version, project and license links, and the embedded release changelog without leaving the extension.

## Requirements

### Requirement: Options page provides an About tab
The Options UI SHALL include an About tab alongside the existing General, Interface, Network, and Advanced tabs, displaying the extension name, the active runtime version from `browser.runtime.getManifest().version`, project/license links, and the embedded changelog.

#### Scenario: Viewing version and metadata in About
- **WHEN** a user opens the Options page and selects the About tab
- **THEN** the tab displays the extension name, the exact `X.Y.Z` version from `browser.runtime.getManifest().version`, and accessible links to the repository and third-party licenses

#### Scenario: Localization of About tab labels
- **WHEN** the Options page is loaded under any supported locale
- **THEN** the About tab label, version label, and changelog heading use i18n keys defined in `src/_locales/en/messages.cson` with fallback support

### Requirement: Embedded changelog is rendered safely under extension CSP
The About tab SHALL load the build-embedded changelog asset (`changelog.json`) from the extension package and render version headings, dates, category subheadings, and bullet items using safe DOM APIs (`createElement` and `textContent`) without `innerHTML` or runtime Markdown parsers.

#### Scenario: Rendering parsed changelog entries
- **WHEN** the About tab loads a valid embedded `changelog.json` containing one or more releases
- **THEN** each release entry is displayed in reverse chronological order with its version, optional release date, category headings, and list items, styled cleanly in both light and dark themes

#### Scenario: Graceful fallback when changelog asset is unavailable or empty
- **WHEN** `changelog.json` fails to load or contains no entries
- **THEN** the About tab still renders the extension version and metadata and displays a localized fallback message instead of throwing an unhandled error
