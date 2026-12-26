# Spec Delta

## MODIFIED Requirements

### Requirement: Shortcut uses direct link admission and feedback

When enabled, plain left-click SHALL submit the clicked link directly with the source referrer and tab title and use the existing task defaults, duplicate detection, and scheduler. Option-click SHALL continue to open download options when enabled. On-page feedback for a direct submission SHALL distinguish admission, duplicate skip, and failure. For a duplicate skip it SHALL name every distinct reason reported by admission and tell the user how to review the link in a download dialog.

#### Scenario: Accepted download

- **WHEN** the user plain-clicks an eligible link with direct click downloading enabled and admission succeeds
- **THEN** the extension creates exactly one task, starts or queues it normally, and confirms it was added

#### Scenario: Link matches more than one blocker

- **WHEN** a direct link submission matches a saving task and a downloaded history record
- **THEN** on-page feedback identifies both the saving task state and the previous download
- **AND** it tells the user how to reach a download dialog to review the link and choose whether to proceed

#### Scenario: An unfinished record or reservation blocks the link

- **WHEN** a direct link submission is skipped because of an unfinished history record or a pending submission
- **THEN** on-page feedback names the actual reason without implying a completed download or a task already created

#### Scenario: Duplicate or failure

- **WHEN** a direct link submission is skipped as a duplicate or fails for another reason
- **THEN** on-page feedback distinguishes the skip from the failure and never reports that a task was added
