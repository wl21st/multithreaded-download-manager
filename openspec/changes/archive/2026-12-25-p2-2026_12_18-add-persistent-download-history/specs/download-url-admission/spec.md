# Spec Delta: download-url-admission

## MODIFIED Requirements

### Requirement: Skip URLs already in the manager

The manager SHALL reject a URL matching a retained task in `queued`, `downloading`, `saving`, or `paused` state, or a persistent history record in `downloaded`, `queued`, `downloading`, or `paused` status. URLs matching only failed tasks or failed history records SHALL remain eligible. URL matching SHALL ignore fragments and preserve query order. Redirected tasks SHALL retain submitted and final URLs for matching.

#### Scenario: An existing task has the URL

- **WHEN** a submitted URL matches a paused, queued, downloading, or saving task
- **THEN** the submission returns a duplicate result without creating a task or starting a transfer for it
- **AND** the existing task keeps its state and settings

#### Scenario: A failed-only URL is submitted again

- **WHEN** a submitted URL matches only retained failed task(s) and failed history record(s)
- **THEN** the manager admits a new task and leaves the failed task row(s) intact

#### Scenario: A URL is blocked by persistent history

- **WHEN** a submitted URL matches a `downloaded`, `queued`, `downloading`, or `paused` history record and no matching active task exists
- **THEN** the submission returns a duplicate result without creating a task

#### Scenario: History override bypasses a persistent record

- **WHEN** a submission specifies history override for a URL matching a blocking history record and no matching active, queued, saving, or paused task exists
- **THEN** the manager admits a new task and issues one clear history-override notification without URL text

#### Scenario: History override does not bypass a retained task

- **WHEN** a submission specifies history override for a URL matching an active, queued, saving, or paused task
- **THEN** the submission returns a duplicate result without creating another task

#### Scenario: A monitored form redirects to a GET download

- **WHEN** a monitored form submission redirects to a GET download URL
- **THEN** the manager uses the final download URL for matching and retains the submitted URL for future matching

#### Scenario: The same URL is submitted concurrently

- **WHEN** two requests submit the same new URL before its first task finishes initializing
- **THEN** at most one request creates a task

#### Scenario: A redirected task is restored

- **WHEN** a task previously followed a redirect and completed (whether still retained or cleared) and the user submits its original URL after restarting Firefox
- **THEN** the manager skips the original URL unless history override is specified

#### Scenario: A form produces distinct downloads

- **WHEN** two monitored form submissions to the same URL redirect to different GET download URLs
- **THEN** the manager admits both downloads if neither final URL is already retained or `downloaded` in history

#### Scenario: URLs differ only by fragment or have different queries

- **WHEN** an added URL is submitted again with a different fragment
- **THEN** the manager skips it
- **AND** submitting a URL with a distinct query remains eligible to create a task

#### Scenario: A completed task is removed or cleared from the panel

- **WHEN** a completed task is removed manually, cleared from the panel, had its file deleted, or was removed by startup cleanup
- **AND** its blocking persistent history record remains
- **THEN** the URL remains blocked unless the submission specifies history override
- **AND** any file preserved by task removal stays in the destination

#### Scenario: Clearing a task does not clear its history

- **WHEN** a task is removed manually, cleared from the panel, or removed by startup cleanup
- **THEN** its persistent history record remains

#### Scenario: A blocking history record is deleted or history is cleared

- **WHEN** no blocking task remains and the matching blocking history record is deleted or download history is cleared
- **THEN** the URL is eligible to be added again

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
