# Spec Delta

## Purpose

Prevent repeat submissions from creating extra tasks for URLs that are already tracked by the download manager.

## ADDED Requirements

### Requirement: Skip URLs already in the manager

The manager SHALL ignore an attempt to add a URL already associated with a retained task in any state. This applies to submissions from dialogs, webpage actions, download monitoring, and Firefox imports. URL matching SHALL use the serialized submitted HTTP(S) URL with its fragment removed and keep query values and their order. Redirects SHALL preserve the submitted URL for future matching.

#### Scenario: An existing task has the URL

- **WHEN** a submitted URL matches a paused, queued, downloading, saving, failed, or completed task
- **THEN** the submission returns a duplicate result without creating a task or starting a transfer for it
- **AND** the existing task keeps its state and settings

#### Scenario: The same URL is submitted concurrently

- **WHEN** two requests submit the same new URL before its first task finishes initializing
- **THEN** at most one request creates a task

#### Scenario: A redirected task is restored

- **WHEN** a retained task previously followed a redirect and the user submits its original URL after restarting Firefox
- **THEN** the manager skips the original URL

#### Scenario: URLs differ only by fragment or have different queries

- **WHEN** an added URL is submitted again with a different fragment
- **THEN** the manager skips it
- **AND** submitting a URL with a distinct query remains eligible to create a task

#### Scenario: A completed task has been removed

- **WHEN** the last task for a URL has been removed manually or by startup cleanup
- **THEN** the URL is eligible to be added again
- **AND** any file preserved by task removal stays in the destination

### Requirement: Report skipped URLs once per submission

The manager SHALL provide a duplicate result to each submission path and issue one Firefox notification per submission that skipped any URLs. The notification SHALL state the skipped count without including URL text. Other entries in the submission SHALL remain eligible to be added.

#### Scenario: Mixed batch

- **WHEN** a batch contains new URLs and repeated URLs, including repeated entries within the batch
- **THEN** the manager creates one task for each distinct eligible URL
- **AND** it sends one notification with the number of entries skipped

#### Scenario: A direct context-menu action is skipped

- **WHEN** the user chooses a direct download or add-paused action for a URL already in the manager
- **THEN** Firefox receives one duplicate notification without opening a dialog

### Requirement: Keep skipped Firefox imports intact

The manager SHALL apply Firefox import cleanup only to items accepted as new tasks.

#### Scenario: A browser download is already tracked

- **WHEN** a manual conversion or an automatic import encounters a duplicate URL
- **THEN** the source Firefox download continues in its existing state and its history entry is retained
