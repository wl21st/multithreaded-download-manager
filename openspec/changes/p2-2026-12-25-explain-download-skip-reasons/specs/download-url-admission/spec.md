# Spec Delta

## MODIFIED Requirements

### Requirement: Skip URLs already in the manager

By default, the manager SHALL reject a URL matching a retained `queued`, `downloading`, `saving`, or `paused` task, a pending submission, or a `downloaded`, `queued`, `downloading`, or `paused` history record. URLs matching only failed tasks or failed history records SHALL remain eligible. URL matching SHALL ignore fragments and preserve query order. Redirected tasks SHALL retain submitted and final URLs for matching.

#### Scenario: An existing task has the URL

- **WHEN** a submitted URL matches a paused, queued, downloading, or saving task and no explicit duplicate override is supplied
- **THEN** the submission returns a duplicate result without creating a task or starting a transfer for it
- **AND** the existing task keeps its state and settings

#### Scenario: A failed-only URL is submitted again

- **WHEN** a submitted URL matches only retained failed tasks and failed history records
- **THEN** the manager admits a new task and leaves the failed task rows intact

#### Scenario: A URL is blocked by persistent history

- **WHEN** a submitted URL matches blocking history and neither override is supplied
- **THEN** the submission returns a duplicate result without creating a task

#### Scenario: History override bypasses a persistent record

- **WHEN** a submission specifies history override for a URL matching a blocking history record and no retained blocking task or pending submission matches
- **THEN** the manager admits a new task and issues one clear history-override notification without URL text

#### Scenario: History override does not bypass a retained task

- **WHEN** a submission specifies only history override for a URL matching an active, queued, saving, or paused task
- **THEN** the submission returns a duplicate result without creating another task

#### Scenario: A monitored form redirects to a GET download

- **WHEN** a monitored form submission redirects to a GET download URL
- **THEN** the manager uses the final download URL for matching and retains the submitted URL for future matching

#### Scenario: The same URL is submitted concurrently

- **WHEN** two ordinary requests submit the same new URL before its first task finishes initializing
- **THEN** at most one request creates a task

#### Scenario: A redirected task is restored

- **WHEN** a task previously followed a redirect and completed (whether still retained or cleared) and the user submits its original URL after restarting Firefox
- **THEN** the manager skips the original URL unless the user explicitly overrides the applicable duplicate check

#### Scenario: A form produces distinct downloads

- **WHEN** two monitored form submissions to the same URL redirect to different GET download URLs
- **THEN** the manager admits both downloads if neither final URL is already retained or `downloaded` in history

#### Scenario: URLs differ only by fragment or have different queries

- **WHEN** an added URL is submitted again with a different fragment
- **THEN** the manager skips it by default
- **AND** submitting a URL with a distinct query remains eligible to create a task

#### Scenario: A completed task is removed or cleared from the panel

- **WHEN** a completed task is removed manually, cleared from the panel, had its file deleted, or was removed by startup cleanup
- **AND** its blocking persistent history record remains
- **THEN** the URL remains blocked by default
- **AND** any file preserved by task removal stays in the destination

#### Scenario: Clearing a task does not clear its history

- **WHEN** a task is removed manually, cleared from the panel, or removed by startup cleanup
- **THEN** its persistent history record remains

#### Scenario: A blocking history record is deleted or history is cleared

- **WHEN** no blocking task remains and the matching blocking history record is deleted or download history is cleared
- **THEN** the URL is eligible to be added again

### Requirement: Report skipped URLs once per submission

The manager SHALL provide a duplicate result to each submission path and send one Firefox skip notification for a submission that skips any URLs. The notification SHALL show the total skipped count, group entries by their specific reasons, and tell the user how to review and proceed. It SHALL NOT include URL text. Other entries in the submission SHALL remain eligible to be added.

#### Scenario: Mixed batch

- **WHEN** a batch contains new and repeated URLs, including an entry that matches both a paused task and a downloaded history record
- **THEN** the manager creates one task for each distinct eligible URL
- **AND** the notification counts each skip once in the total and once under each applicable reason

#### Scenario: A direct context-menu action is skipped

- **WHEN** a direct context-menu action or a monitor pre-check skips a URL
- **THEN** Firefox receives one skip notification naming the reasons and telling the user how to review the URL in a download dialog
- **AND** no dialog opens automatically

## ADDED Requirements

### Requirement: Duplicate results list the exact reasons

A duplicate result SHALL list every distinct blocker found: each matching retained task state, any pending submission, each matching blocking history status, and any retained completion not confirmed in history. It SHALL NOT list bypassed checks as blockers or describe an unfinished record or pending submission as a completed download.

#### Scenario: Several blockers match one URL

- **WHEN** an ordinary submission matches a paused task, a saving task, and a downloaded history record
- **THEN** the result identifies the paused task, the saving task, and the previous download as distinct reasons

#### Scenario: An earlier entry is still being checked

- **WHEN** another entry in the same batch has reserved a matching URL
- **THEN** the result identifies the pending submission, even if the earlier entry later does not create a task

#### Scenario: History cannot be read

- **WHEN** a URL matches a retained blocking task but history lookup fails
- **THEN** the result still identifies the retained task state
- **AND** it does not claim a history match without evidence

#### Scenario: A retained completion is unconfirmed

- **WHEN** a retained completed download blocks the URL and a matching completed history record is unavailable
- **THEN** the result identifies the retained completion

### Requirement: Users can proceed with a skipped entry

An Add, Create, or opened Monitor dialog SHALL stay open after a duplicate skip and list each skipped entry with its reasons and one **Download anyway** action. The action SHALL bypass only duplicate checks for that entry on that attempt. It SHALL preserve the original options, start mode, and batch position and SHALL NOT affect earlier tasks or reservations or apply to other entries.

#### Scenario: Every submitted entry is skipped

- **WHEN** every entry submitted from a download dialog matches only a retained task or pending submission
- **THEN** the dialog stays open and each entry shows its reasons and a **Download anyway** action

#### Scenario: Download anyway proceeds despite multiple blockers

- **WHEN** the user chooses **Download anyway** for an entry matching a paused task and download history
- **THEN** the manager resubmits only that entry with its original options and batch position
- **AND** it leaves the existing paused task and other listed entries alone

#### Scenario: Download anyway proceeds during a pending submission

- **WHEN** the user chooses **Download anyway** for an entry whose URL is still reserved by another submission
- **THEN** the manager may create a new task without releasing or replacing that reservation
- **AND** an ordinary request for the same URL is skipped as a pending submission until that new creation finishes

#### Scenario: Nothing remains to review

- **WHEN** no failed or skipped entry remains after submission
- **THEN** the dialog closes

### Requirement: Users can proceed with a duplicate URL edit

When a URL edit is refused because of a duplicate, the edit dialog SHALL keep the pending edits visible, show all duplicate reasons, and offer **Apply anyway** for that edit. The explicit action bypasses only duplicate checks. A refusal unrelated to duplicate detection SHALL NOT be presented as a duplicate.

#### Scenario: A URL edit matches a retained task and history

- **WHEN** a user attempts an edit to a URL that matches another task and a history record
- **THEN** both reasons are displayed and the edit is not applied until the user explicitly proceeds
- **AND** applying the edit does not change the other task
