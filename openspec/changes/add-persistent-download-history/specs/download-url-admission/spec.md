# Spec Delta: download-url-admission

## MODIFIED Requirements

### Requirement: Skip URLs already in the manager

The manager SHALL ignore attempts to add a URL matching a paused, queued, downloading, or saving task, or a `downloaded` history record (including after task removal or cleanup), unless history override is specified. URLs matching only `failed` task(s) with no `downloaded` history SHALL be admitted as new tasks while leaving existing failed rows intact. Matching SHALL use the fragment-stripped submitted HTTP(S) URL, keeping query order, redirects, and monitored GET final URLs.

#### Scenario: An existing task has the URL

- **WHEN** a submitted URL matches a paused, queued, downloading, or saving task
- **THEN** the submission returns a duplicate result without creating a task or starting a transfer for it
- **AND** the existing task keeps its state and settings

#### Scenario: A completed task has been removed

- **WHEN** a completed task for a URL has been removed manually, cleared from the panel, had its file deleted, or was removed by startup cleanup
- **AND** the submission does not specify a history override
- **THEN** the submission returns a duplicate result based on persistent `downloaded` history without creating a task
- **AND** any file preserved by task removal stays in the destination

#### Scenario: Only a failed task exists for the URL

- **WHEN** a submitted URL matches one or more retained `failed` tasks and has no active, queued, saving, or paused task and no `downloaded` record in persistent download history
- **THEN** the manager creates a new task for the URL
- **AND** the existing `failed` task row(s) remain intact in the manager

#### Scenario: The same URL is submitted concurrently

- **WHEN** two requests submit the same new URL before its first task finishes initializing
- **THEN** at most one request creates a task

#### Scenario: A redirected task is restored

- **WHEN** a task previously followed a redirect and completed (whether still retained or cleared) and the user submits its original URL after restarting Firefox
- **THEN** the manager skips the original URL unless history override is specified

#### Scenario: A form produces distinct downloads

- **WHEN** two monitored form submissions to the same URL redirect to different GET download URLs
- **THEN** the manager admits both downloads if neither final URL is active or `downloaded` in history

#### Scenario: URLs differ only by fragment or have different queries

- **WHEN** an active or downloaded URL is submitted again with a different fragment
- **THEN** the manager skips it
- **AND** submitting a URL with a distinct query remains eligible to create a task

## ADDED Requirements

### Requirement: Allow explicit per-submission history override with notification

The manager SHALL provide explicit, non-persistent history override controls (never a global disable setting): an unchecked-by-default "Ignore download history" checkbox in Add, Create, and Monitor dialogs, and `Option+Shift+Click` on webpage links when click-to-download is enabled. Dialogs and webpage context menus SHALL NOT bind hidden modifier-key overrides. When an override admits URL(s) present in `downloaded` history, the manager SHALL issue a clear override notification without URL text.

#### Scenario: Dialog submission overrides download history

- **WHEN** the user checks "Ignore download history" in the Add, Create, or Monitor dialog and submits a URL that has a `downloaded` record in history (and no active, queued, saving, or paused task)
- **THEN** the manager creates a new download task for that URL
- **AND** issues one Firefox notification stating that the URL was in download history and an override download was started

#### Scenario: Dialog override checkbox does not persist across openings

- **WHEN** the user checks "Ignore download history", submits a dialog, and later opens the dialog again
- **THEN** the "Ignore download history" checkbox is unchecked by default

#### Scenario: Webpage Option+Shift+Click overrides history in plain-click mode

- **WHEN** `plainClickDownload` is enabled and the user `Option+Shift+Click`s a link whose URL is `downloaded` in history
- **THEN** the manager creates a new direct download task ignoring history
- **AND** displays a clear override notification and in-page override confirmation toast

#### Scenario: Webpage Option+Shift+Click pre-arms dialog in option-click-only mode

- **WHEN** `optionClickDownload` is enabled, `plainClickDownload` is disabled, and the user `Option+Shift+Click`s a link
- **THEN** the manager opens the options dialog for that link with "Ignore download history" pre-checked

#### Scenario: Override submission matches no history entry

- **WHEN** the user submits a brand-new URL with history override enabled
- **THEN** the manager creates the task normally without issuing a history-override notification

#### Scenario: Override submission matches an active task

- **WHEN** the user submits a URL with history override enabled while an active, queued, saving, or paused task for that URL is already in the manager
- **THEN** the submission returns a duplicate result without creating another task
- **AND** no history-override notification is issued
