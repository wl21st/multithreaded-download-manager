# Spec Delta

## Purpose

Defines single-RPC memory-backed parallel initialization, readiness-gated submit and `Enter` behavior, and single-pass flicker-free rendering for the Edit Task dialog (`dialog/edit.html`).

## ADDED Requirements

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
