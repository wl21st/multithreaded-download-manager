# edit-task-dialog Specification

## Purpose

Defines default Enter-key submission behavior, primary-button emphasis, Top 5 human-entropy filename suggestions backed by local template resolution, and dialog-scoped preset persistence for the Edit Task dialog (`dialog/edit.html`).

## Requirements

### Requirement: Preserve explicitly entered URLs on submission and retry
The dialog SHALL submit the actual URL entered by the user or captured for a monitored download, without repeated-query rewriting. It SHALL retain that URL when retrying a failed submission or proceeding with a skipped entry. An explicit URL edit SHALL use the edited URL; repeated-query normalization SHALL only affect duplicate admission.

#### Scenario: Retry a failed submission with a compounded query
- **WHEN** a submission of `https://a.com/dl?click=1?click=1` fails and the user retries it
- **THEN** the retry submits the same URL and options, not the normalized duplicate key

#### Scenario: Apply an explicit URL edit
- **WHEN** an editable task's URL is changed and the edit is admitted, including after a duplicate override
- **THEN** the task retains the user-entered URL, not its normalized comparison key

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

### Requirement: Edit Task dialog gates submission and Enter activation until required fields are initialized
The Edit Task dialog MUST keep submission disabled (and MUST NOT trigger form submission or HTML5 constraint validation on `Enter`) until asynchronous initialization has populated required form fields and determined read-only status.

#### Scenario: Pressing Enter immediately after opening Download with options
- **WHEN** the Edit Task dialog opens for a new or monitored task (`taskId === undefined`) and the user presses `Enter` before or right as initialization completes
- **THEN** the dialog does NOT run premature constraint validation against an unpopulated `maxThreads` or `minChunkSize` field, does NOT move focus onto `maxThreads` (`4`), and submits cleanly once the form is initialized and ready

#### Scenario: Pressing Enter immediately after opening Panel Edit by task ID
- **WHEN** the Edit Task dialog opens for an existing task (`?id=...`) and the user presses `Enter` before task data finishes loading
- **THEN** the dialog does NOT submit incomplete fields or trigger premature validation on an empty `url` input; once task data loads, editable tasks focus the submit button and allow `Enter` submission while non-editable tasks enter `.readonly` mode and ignore `Enter`

### Requirement: Edit Task dialog fetches initialization state in a single background round-trip with graceful fallback
The Edit Task dialog MUST obtain its needed settings, platform OS, fallback encoding, and task data (when editing by ID) in a single round-trip from the background page's in-memory state, falling back to a single parallel client batch only if the combined endpoint is unavailable.

#### Scenario: Opening Edit Task dialog from the extension runtime
- **WHEN** `dialog/edit.html` initializes for either a new/monitored task or an existing task by ID
- **THEN** the dialog receives settings (`showAddPaused`, network defaults, `rememberLastNetworkOptions`, filename/encoding settings, `monitorDownloadShowBuiltinActions`), platform OS, `fallbackEncoding`, and `taskData` (when `taskId` is present) from one background call without firing redundant `storage.local.get` or duplicate `getPlatformInfo` calls

### Requirement: Edit Task dialog populates suggestions and reveals UI in a single pass
The Edit Task dialog MUST compute and render Top 5 filename suggestions once using the loaded settings, platform OS, and fallback encoding, and MUST keep the form visually hidden until the initial populate pass completes so controls, buttons, and suggestions do not visibly reflow across multiple stages.

#### Scenario: New or monitored task computes suggestions once with real settings and OS
- **WHEN** `dialog/edit.html` opens for a new or monitored task
- **THEN** Top 5 filename suggestions and the default `filenameTemplate` value are computed once after settings, platform OS, and fallback encoding arrive, rather than rendering once with default `Settings()` / `'win'` and overwriting them afterward

#### Scenario: Non-editable existing task enters readonly without flashing OK button
- **WHEN** the Edit Task dialog is opened for a completed or non-editable task (`?id=...`)
- **THEN** `.readonly` is applied before the form becomes visible so the `.submit` (**OK**) button never flashes visible before disappearing

### Requirement: Panel Edit opens an in-panel modal without spawning a popup window
When the user activates **Edit** on a task inside `panel/panel.html` (via the task row button or panel context menu), the extension MUST display an in-panel Edit Task modal using the task's in-memory state instead of calling `browser.windows.create` / `openPopupWindow`.

#### Scenario: Editing an editable task from the panel
- **WHEN** the user clicks Edit on a paused, downloading, queued, or failed task in `panel/panel.html`
- **THEN** the in-panel Edit modal opens immediately without calling `openPopupWindow`, populates all fields, Top 5 filename suggestions, metadata labels, and preset memory, focuses the primary **OK** button, and submits changes via `editTaskData` on **OK** or `Enter`

#### Scenario: Editing a completed or non-editable task from the panel
- **WHEN** the user clicks Edit on a completed or saving task in `panel/panel.html`
- **THEN** the in-panel Edit modal opens in `.readonly` mode with disabled selects, read-only inputs, hidden **OK** button, and **Close** button, and ignores `Enter` submission

### Requirement: In-panel Edit modal dismisses cleanly without closing the panel
Cancelling, pressing `Escape`, clicking the backdrop, or submitting an edit in the in-panel Edit modal MUST close only the modal and keep `panel/panel.html` open, and MUST reset transient form state before opening another task.

#### Scenario: Dismissing modal with Escape or Cancel and opening a second task
- **WHEN** the user opens Edit on task A (which has a referrer/checksum or is `.readonly`), dismisses via `Escape` or **Cancel**, and opens Edit on task B (which has no referrer/checksum and is editable)
- **THEN** `panel.html` remains open, task A's values and `.readonly` state do not leak into task B, and if a task is removed while being edited, the modal closes automatically
