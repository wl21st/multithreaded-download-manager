# Proposal

## Why

Users downloading files from webpages often want the source browser tab's title included in the output filename or subfolder path, along with predefined template presets and a configurable global default pattern in Options. Existing filename templates only support `*...*` placeholders (where `*title*` conflicts with Markdown formatting), do not capture the invoking tab's title, and keep the global default template hidden from Options UI.

## What Changes

- Add `%title` placeholder support to output filename templates (`%title` only; no `*title*` token) for inserting the source browser tab title, while preserving existing `*...*` expressions (`*name*`, `*base*`, `*ext*`, `*text*`, date/time, etc.) and keeping literal non-placeholder `%` characters sanitized.
- Capture and persist the browser tab title on tasks created from webpage link context menus, the Create dialog, and download monitoring when a source tab is available.
- Add a configurable setting for missing or empty tab titles: by default, resolve `%title` to an empty string without `-` or `_` separators on either side (or an empty subfolder segment), with an option to leave surrounding literal separators intact.
- Expose global default output filename template configuration in Options with predefined template presets (`*name*` by default, `%title - *name*`, `%title/*name*`, `*host*/*name*`, `*year*-*month.00*-*day.00*_*name*`, `*year*-*month.00*-*day.00*/*name*`, and Custom), an always-visible editable pattern input synced with the preset selector, and a live preview.
- Add a preset selector and placeholder picker to the Create and Edit download dialogs for per-task filename template entry.

## Capabilities

### New Capabilities

- `filename-templates`: Output filename template placeholder resolution (`%title` browser tab title capture, sanitization, configurable missing-title behavior), predefined template presets, and default/per-task template configuration UI.

### Modified Capabilities

<!-- None in openspec/specs/. -->

## Impact

Targets `src/common/task-data.ts`, `src/common/settings.ts`, `src/background/filename-template.ts`, `src/background/webpage-menu.ts`, `src/background/monitor.ts`, `src/dialog/create.ts`, `src/dialog/edit.ts`, `src/dialog/task-form.pug`, `src/dialog/task-form.ts`, `src/options/options.pug`, `src/options/options.ts`, localized strings under `src/_locales/`, and filename-template unit/integration tests.
