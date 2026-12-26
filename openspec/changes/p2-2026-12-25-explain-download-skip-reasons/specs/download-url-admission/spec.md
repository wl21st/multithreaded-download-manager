# Spec Delta

## MODIFIED Requirements

### Requirement: Report skipped URLs once per submission

The manager SHALL provide a duplicate result to each submission path and issue one Firefox notification per submission that skipped any URLs. The notification SHALL state the skipped count grouped by skip reason without including URL text, and SHALL include one override hint when any skipped URL was blocked by download history. Other entries in the submission SHALL remain eligible to be added.

#### Scenario: Mixed batch

- **WHEN** a batch contains new URLs and repeated URLs, including repeated entries within the batch
- **THEN** the manager creates one task for each distinct eligible URL
- **AND** it sends one notification with the number of entries skipped for each reason

#### Scenario: A direct context-menu action is skipped

- **WHEN** the user chooses a direct download or add-paused action for a URL already in the manager
- **THEN** Firefox receives one duplicate notification stating the reason, without opening a dialog

## ADDED Requirements

### Requirement: Duplicate results state the skip reason

Every duplicate result SHALL identify why the URL was skipped: a retained task in `queued`, `downloading`, `saving`, or `paused` state (with that state), a concurrent submission of the same URL still being added, or a download history or recent completed-download match (with its history status when known). It SHALL also state whether history override can admit the URL. Only history and recent completed-download matches SHALL be overridable.

#### Scenario: A URL matches a retained task

- **WHEN** a submitted URL matches a retained task in `downloading`, `queued`, `saving`, or `paused` state
- **THEN** the duplicate result identifies that task state as the reason
- **AND** the result is not overridable

#### Scenario: A URL matches a concurrent submission

- **WHEN** a submitted URL matches another submission that has not yet finished creating its task
- **THEN** the duplicate result identifies the concurrent submission as the reason
- **AND** the result is not overridable

#### Scenario: A URL matches persistent history

- **WHEN** a submitted URL matches a `downloaded`, `queued`, `downloading`, or `paused` history record and no matching task is retained
- **THEN** the duplicate result identifies download history and the record's status as the reason
- **AND** the result is overridable

#### Scenario: A URL matches a recently completed task not confirmed in history

- **WHEN** a submitted URL matches a completed task whose history record is unconfirmed or whose history lookup failed
- **THEN** the duplicate result identifies a recent completed download as the reason
- **AND** the result is overridable

### Requirement: Skip messages explain the reason and how to proceed

Messages that report a task-based skip SHALL say the URL is already downloading, queued, saving, or paused and was ignored. They SHALL NOT suggest an override and SHALL NOT include URL text in notifications.

#### Scenario: A downloading task is submitted again

- **WHEN** a URL is submitted while a task for it is downloading
- **THEN** the message says the URL is already downloading and was ignored
- **AND** the message does not mention history override

#### Scenario: A queued or paused task is submitted again

- **WHEN** a URL is submitted while a task for it is queued or paused
- **THEN** the message names that state and says the submission was ignored
- **AND** the message does not mention history override

### Requirement: History skip messages explain how to override

Messages that report a history-based skip SHALL say the URL was downloaded before or has an unfinished history record, and SHALL tell the user how to override: the "Ignore download history" option in a dialog, or Option+Shift+Click on a webpage link. They SHALL NOT include URL text in notifications.

#### Scenario: A downloaded URL is submitted again

- **WHEN** a URL is submitted that has a `downloaded` history record and no retained task
- **THEN** the message says the URL was downloaded before and is in download history
- **AND** the message states how to override the skip

#### Scenario: A history record is unfinished

- **WHEN** a URL is submitted that matches a `queued`, `downloading`, or `paused` history record and no retained task
- **THEN** the message says history shows an earlier unfinished download of the URL
- **AND** the message states how to override the skip

#### Scenario: A batch skips for several reasons

- **WHEN** one submission skips entries for more than one reason
- **THEN** the single notification lists the count for each reason
- **AND** it includes the override hint once

### Requirement: Dialog submissions keep history-skipped entries open

When an Add, Create, or Monitor dialog submission skips entries because of download history, the dialog SHALL stay open and list each such entry with its reason. Each listed entry SHALL offer a "Download anyway" action that resubmits only that entry with history override, preserving its original options and batch position. Entries skipped because of a retained task or concurrent submission SHALL be reported with their reason but SHALL NOT offer an override.

#### Scenario: A dialog entry is skipped because of history

- **WHEN** a dialog submission includes a URL with a `downloaded` history record and no retained task
- **THEN** the dialog stays open and lists the entry with the history reason
- **AND** the entry offers "Download anyway"

#### Scenario: Download anyway resubmits one entry

- **WHEN** the user chooses "Download anyway" for one listed entry
- **THEN** the manager resubmits only that entry with history override and its original options and batch position
- **AND** other listed entries are unchanged

#### Scenario: Download anyway still meets a retained task

- **WHEN** a task for the entry's URL has become active, queued, saving, or paused before the resubmission
- **THEN** the entry is reported as skipped because of that task
- **AND** no override is offered for it

#### Scenario: A dialog entry is skipped because of a retained task

- **WHEN** a dialog submission includes a URL matching a retained task
- **THEN** the entry is reported with the task-state reason and no "Download anyway" action
- **AND** the rest of the submission is still processed

#### Scenario: Every entry is created

- **WHEN** a dialog submission creates a task for every entry
- **THEN** the dialog closes as before

### Requirement: Edit and monitor skips use the same reasons

Editing a task URL to one already tracked, and monitored downloads skipped before opening a dialog, SHALL report the same specific reason and override guidance as other submission paths. A task URL edit that matches download history SHALL tell the user how to proceed, and SHALL NOT silently drop the edit.

#### Scenario: A task URL is edited to a URL in history

- **WHEN** the user edits a task URL to one with a blocking history record and no retained task
- **THEN** the edit is not applied
- **AND** the dialog shows the history reason

#### Scenario: A task URL is edited to a URL of another task

- **WHEN** the user edits a task URL to one matching another retained task
- **THEN** the edit is not applied
- **AND** the dialog shows the task-state reason without an override suggestion

#### Scenario: A monitored download is already tracked

- **WHEN** download monitoring skips a URL before showing a dialog
- **THEN** the notification states the skip reason for that URL, with the override hint when history caused it
