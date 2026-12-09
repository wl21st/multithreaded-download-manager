# filename-templates Specification

## Purpose

Enable customizable output filename template placeholders (`%title` for source browser tab title with configurable missing-title handling), predefined template presets, and default/per-task template selection UI.

## Requirements

### Requirement: Tab title placeholder token
The system SHALL support `%title` in output filename templates to insert the download's captured browser tab title, and MUST NOT treat `*title*` as a tab title placeholder. Templates containing `%title` MUST be recognized as template expressions rather than static literal filenames during batch task creation.

#### Scenario: Combined tab title and filename template
- **WHEN** a task is created from a tab titled `"Release Notes"` with template `"%title - *name*"` and URL `"https://example.com/app-v2.zip"`
- **THEN** the resolved filename starts with `"Release Notes - app-v2.zip"`

#### Scenario: Tab title used as a template subfolder
- **WHEN** a task is created from a tab titled `"Docs"` with template `"%title/*name*"` and URL `"https://example.com/guide.pdf"`
- **THEN** the resolved relative output path is `"Docs/guide.pdf"`

#### Scenario: Asterisk title token is not expanded
- **WHEN** a template contains `"*title*"`
- **THEN** the template engine does not resolve it as a tab title expression and treats it according to unknown `*...*` expression error handling

### Requirement: Compatibility with existing placeholders and percent characters
The system MUST continue resolving all existing `*...*` placeholders alongside `%title`. Placeholder expansion MUST occur before component sanitization so `%title` expands cleanly while literal `%` characters outside recognized placeholders remain sanitized as safe characters.

#### Scenario: Mixed placeholder syntax
- **WHEN** a template uses `"*year*-*month.00*_%title_*base**ext*"`
- **THEN** both `%title` and the `*...*` expressions expand into the output filename before OS sanitization

#### Scenario: Literal percent characters outside placeholders
- **WHEN** a template or resolved URL segment contains `"%20"` or `"100%"` alongside `%title`
- **THEN** only `%title` is treated as a tab title placeholder and any remaining `%` characters are sanitized according to filename component safety rules

### Requirement: Browser tab title capture across download entry points
The system SHALL capture and persist the source browser tab title when creating downloads from webpage link context menus, the Create dialog, and monitored tab downloads whenever a source tab is available, so initial resolution, header-driven filename updates, and task editing use the same tab title.

#### Scenario: Webpage link context menu download
- **WHEN** the user starts, queues as paused, or opens download options for a link from a webpage tab titled `"Project Files"`
- **THEN** the created task or prefilled options dialog receives `"Project Files"` as its captured tab title

#### Scenario: Create dialog multi-link or address download
- **WHEN** the user submits downloads from the Create dialog with a selected source tab titled `"Media Gallery"`
- **THEN** each created task persists `"Media Gallery"` as its captured tab title

#### Scenario: Server Content-Disposition updates filename later
- **WHEN** a task created with template `"%title - *name*"` and tab title `"Project Files"` later receives a `Content-Disposition` filename `"archive.tar.gz"`
- **THEN** the re-resolved filename preserves the captured tab title and updates to `"Project Files - archive.tar.gz"`

### Requirement: Tab title sanitization and path confinement
The system MUST sanitize resolved `%title` values as single filename or folder components, preserving valid Unicode while replacing path separators, parent-traversal segments, control characters, and OS-incompatible punctuation so a webpage title cannot inject extra subdirectories or escape the destination root.

#### Scenario: Tab title contains slashes, traversal, and Unicode
- **WHEN** a tab is titled `"../项目/Part: 1?"` and the template is `"%title - *name*"`
- **THEN** separators and unsafe characters inside `%title` are sanitized within a single component while `"项目"` and valid Unicode remain intact and confined within the destination root

### Requirement: Configurable missing tab title handling
The system SHALL provide a setting controlling how `%title` resolves when no non-empty source tab title is available (such as manual address entry or an `about:blank` redirect tab). By default, missing `%title` SHALL emit an empty string without `-` or `_` separators (and adjacent spaces) on either side or an empty subfolder segment; users MAY alternatively configure it to emit an empty string while keeping surrounding literal separators intact.

#### Scenario: Default mode omits - and _ separators on both sides
- **WHEN** the missing-title setting uses the default strip-separators mode and a task without a tab title downloads `"file.zip"` with template `"%title - *name*"`, `"*base*_%title*ext*"`, or `"-%title-*name*"`
- **THEN** `%title` emits an empty string without `-` or `_` separators on either side, resolving to `"file.zip"`

#### Scenario: Default mode when `%title` is a subfolder segment
- **WHEN** the missing-title setting uses the default strip-separators mode and a task without a tab title uses template `"%title/*name*"` for `"file.zip"`
- **THEN** the empty subfolder segment is omitted and the output path becomes `"file.zip"`

#### Scenario: Keep-separators mode preserves surrounding template literals
- **WHEN** the missing-title setting is configured to keep literal separators and a task without a tab title uses template `"[%title] *name*"` for `"file.zip"`
- **THEN** `%title` emits `""` with surrounding literals preserved, resolving to `"[] file.zip"`

### Requirement: Predefined output filename templates
The system SHALL provide built-in predefined output filename templates—defaulting to `*name*`, alongside `%title - *name*`, `%title/*name*`, `*host*/*name*`, `*year*-*month.00*-*day.00*_*name*`, and `*year*-*month.00*-*day.00*/*name*`—and a Custom mode accepting any custom template pattern.

#### Scenario: Current filename behavior remains the default
- **WHEN** no custom default template has been configured by the user
- **THEN** the active default template is `*name*`, preserving existing filename resolution for links and downloads

#### Scenario: Selecting a predefined template applies its pattern globally
- **WHEN** the user selects the `"Tab title subfolder"` preset (`"%title/*name*"`) as the default template
- **THEN** subsequent tasks created without a per-task filename override resolve using `"%title/*name*"`

### Requirement: Default template configuration in Options
The Options page SHALL provide a global default template preset selector paired with an always-visible editable pattern input and live output preview backed by the global default template setting. Selecting a preset MUST populate the pattern input, and editing the pattern MUST switch the preset selector to Custom unless the text matches a predefined template.

#### Scenario: Custom default pattern syncs with preset selector and preview
- **WHEN** the user edits the Options default pattern input to `"%title_*base**ext*"`
- **THEN** the preset selector switches to Custom, the live preview updates to show a sample resolved output, and new tasks without an override use that custom default pattern

#### Scenario: Typing a built-in pattern selects its matching preset
- **WHEN** the user enters `"*host*/*name*"` in the Options default pattern input
- **THEN** the preset selector reflects the matching `"Host subfolder"` preset

#### Scenario: Blank global pattern reverts to built-in default
- **WHEN** the user clears the Options default pattern input
- **THEN** resolution falls back to `*name*` so downloads always receive a valid template

### Requirement: Per-task preset and placeholder selection in task dialogs
The Create and Edit download dialogs SHALL provide a preset selector and placeholder picker alongside the per-task filename template input so users can apply a predefined pattern or insert placeholders (`%title` and `*...*` tokens) for that task without modifying the global default setting.

#### Scenario: Applying a preset in Create dialog
- **WHEN** the user selects a predefined template in the Create dialog's template picker
- **THEN** the dialog's per-task filename template input is populated with that preset's pattern while the global default template setting remains unchanged

#### Scenario: Inserting a placeholder in Create or Edit dialog
- **WHEN** the user picks `%title` from the placeholder picker in an editable Create or Edit dialog
- **THEN** `%title` is inserted into the per-task filename template input without altering the global default setting

#### Scenario: Read-only completed or non-editable tasks remain locked
- **WHEN** the user opens the Edit dialog for a non-editable completed task
- **THEN** the per-task template controls do not allow modifying the task's filename template
