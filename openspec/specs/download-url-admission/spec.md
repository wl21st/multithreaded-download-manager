# download-url-admission Specification

## Purpose

Prevent repeat submissions from creating extra tasks for URLs that are already tracked by the download manager.

## Requirements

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

- **WHEN** a retained task previously followed a redirect and the user submits its original URL after restarting Firefox
- **THEN** the manager skips the original URL

#### Scenario: A form produces distinct downloads

- **WHEN** two monitored form submissions to the same URL redirect to different GET download URLs
- **THEN** the manager admits both downloads if neither final URL is already retained

#### Scenario: URLs differ only by fragment or have different queries

- **WHEN** an added URL is submitted again with a different fragment
- **THEN** the manager skips it
- **AND** submitting a URL with a distinct query remains eligible to create a task

#### Scenario: A completed task is removed or cleared from the panel

- **WHEN** a completed task is removed manually, cleared from the panel, or removed by startup cleanup
- **AND** its blocking persistent history record remains
- **THEN** the URL remains blocked unless the submission specifies history override
- **AND** any file preserved by task removal stays in the destination

#### Scenario: Clearing a task does not clear its history

- **WHEN** a task is removed manually, cleared from the panel, or removed by startup cleanup
- **THEN** its persistent history record remains

#### Scenario: A blocking history record is deleted or history is cleared

- **WHEN** no blocking task remains and the matching blocking history record is deleted or download history is cleared
- **THEN** the URL is eligible to be added again

### Requirement: Report skipped URLs once per submission

The manager SHALL provide a duplicate result to each submission path and issue one Firefox notification per submission that skipped any URLs. The notification SHALL state the skipped count without including URL text. Other entries in the submission SHALL remain eligible to be added.

#### Scenario: Mixed batch

- **WHEN** a batch contains new URLs and repeated URLs, including repeated entries within the batch
- **THEN** the manager creates one task for each distinct eligible URL
- **AND** it sends one notification with the number of entries skipped

#### Scenario: A direct context-menu action is skipped

- **WHEN** the user chooses a direct download or add-paused action for a URL already in the manager
- **THEN** Firefox receives one duplicate notification without opening a dialog

### Requirement: Recover from task creation failures

When task creation fails, the manager SHALL leave a way to complete the download.

#### Scenario: Direct monitoring cannot create a task

- **WHEN** task creation fails for an intercepted download in direct mode
- **THEN** the original Firefox request continues

#### Scenario: An add dialog submission contains failures

- **WHEN** task creation fails for any entries in an add dialog submission
- **THEN** the dialog stays open, shows which entries failed, and offers to retry only those entries with their original options and batch positions

### Requirement: Keep skipped Firefox imports intact

The manager SHALL apply Firefox import cleanup only to items accepted as new tasks.

#### Scenario: A browser download is already tracked

- **WHEN** a manual conversion or an automatic import encounters a duplicate URL
- **THEN** the source Firefox download continues in its existing state and its history entry is retained
