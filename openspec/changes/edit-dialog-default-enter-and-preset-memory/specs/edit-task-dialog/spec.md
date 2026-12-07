# Spec Delta

## Purpose

Defines default Enter-key submission behavior, primary-button emphasis, Top 5 human-entropy filename suggestions backed by local template resolution, and dialog-scoped preset persistence for the Edit Task dialog (`dialog/edit.html`).

## ADDED Requirements

### Requirement: Default primary button activation on Enter in the Edit Task dialog
The Edit Task dialog SHALL activate its primary submit action (**Download** for new or monitored tasks, **OK** for editable existing tasks) when the user presses `Enter` with no modifier keys while the dialog is editable, including on initial open and while focus is on a `<select>` control.

#### Scenario: Pressing Enter immediately after opening Download with options
- **WHEN** the Edit Task dialog opens for a new task with a valid URL and the user presses `Enter` before focusing any input field
- **THEN** the dialog triggers primary form submission (**Download**) subject to standard form validation

#### Scenario: Pressing Enter after selecting a suggestion or preset
- **WHEN** the user picks an item in the Top 5 suggestion selector or filename preset selector while the selector remains focused and presses `Enter`
- **THEN** the dialog triggers primary form submission (**Download** or **OK**) without requiring a mouse click or moving focus to a text input

#### Scenario: Pressing Enter while IME composition is active
- **WHEN** the user presses `Enter` during IME text composition or with modifier keys held
- **THEN** the dialog does not intercept the keystroke to submit the form

### Requirement: Preserving native Enter behavior for secondary controls and read-only dialogs
The Edit Task dialog MUST allow focused secondary controls (non-submit buttons, links, disclosure summaries, and multiline text fields) to handle `Enter` normally, and MUST NOT submit via `Enter` when the dialog is in read-only mode.

#### Scenario: Pressing Enter on Cancel or secondary action button
- **WHEN** focus is on Cancel, Add paused, or a download-monitor browser continuation button and the user presses `Enter`
- **THEN** that focused button executes its own action instead of triggering the primary submit button

#### Scenario: Pressing Enter in read-only Edit Task dialog
- **WHEN** the Edit Task dialog is opened for a non-editable completed or read-only task and the user presses `Enter`
- **THEN** the dialog does not submit any task modification

### Requirement: Primary button visual emphasis
The Edit Task dialog SHALL visually style the visible primary submit button (**Download** / **OK**) as the default action button in both light and dark themes whenever the dialog is not read-only.

#### Scenario: Editable dialog displays default button styling
- **WHEN** the Edit Task dialog opens in an editable state (new task, download monitor prompt, or editable existing task)
- **THEN** the primary submit button displays distinct default-action styling compared to Cancel and secondary action buttons

### Requirement: Top 5 human-entropy filename suggestion combo with highest as default
For new and monitored tasks in the Edit Task dialog, the system SHALL resolve candidate filename templates locally using the task URL, captured tab title, and any `Content-Disposition` filename, rank distinct resolved outputs by a human-readability/human-entropy heuristic, present up to the Top 5 suggestions in a selector, and always default the dialog on open to the highest-scoring Top 5 suggestion while allowing the user to override it via the combo, preset selector, or filename input.

#### Scenario: Highest-scoring suggestion is selected by default on open
- **WHEN** the Edit Task dialog opens for a new or monitored task (even if a different preset was remembered earlier)
- **THEN** the Top 5 suggestion selector lists up to five distinct resolved filename candidates ranked by human readability and selects the highest-scoring suggestion as the active default

#### Scenario: Low-entropy server filename yields to descriptive tab-title preset
- **WHEN** the download monitor opens the Edit Task dialog for a generic or opaque filename (such as `"download.zip"` or a hex hash) from a tab titled `"Release Notes v2.1"`
- **THEN** a resolved candidate incorporating the tab title outranks the bare opaque filename and becomes the default Top 5 suggestion

#### Scenario: Human user overrides default suggestion from the Top 5 combo
- **WHEN** the user picks a different entry from the Top 5 suggestion selector
- **THEN** the filename template input and preset selector update to that chosen candidate so the user overrides the automatic default

#### Scenario: Editing an existing task preserves its stored template
- **WHEN** the Edit Task dialog opens for an existing task by ID (`?id=...`)
- **THEN** the dialog keeps the existing task's stored filename template rather than replacing it with an automatic Top 5 suggestion

### Requirement: Dialog-scoped preset selection sync and memory
The Edit Task dialog SHALL keep its preset selector synchronized with the active filename template and remember the user's explicitly selected preset in dialog-local storage without modifying the global default filename template setting, using that remembered preset as a candidate/tie-breaker while never blocking the highest-scoring Top 5 suggestion from defaulting on open.

#### Scenario: Selecting a preset keeps selector synced and persists locally
- **WHEN** the user selects a preset in the Edit Task dialog's preset selector
- **THEN** the filename template input updates to that preset's pattern, the preset selector retains that selection, and the global default template setting remains unchanged

#### Scenario: Monitor prompt exposes Content-Disposition filename for local resolution
- **WHEN** the download monitor opens the Edit Task dialog for a response carrying a `Content-Disposition` filename
- **THEN** the dialog receives the `Content-Disposition` substitute filename so Top 5 template candidates resolve `*name*` accurately and the original filename remains visible when a template overrides it
