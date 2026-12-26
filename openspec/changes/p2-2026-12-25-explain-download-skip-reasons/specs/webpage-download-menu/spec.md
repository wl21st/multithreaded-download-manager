# Spec Delta

## MODIFIED Requirements

### Requirement: Shortcut uses direct link admission and feedback
Option-click SHALL submit the clicked link directly with the source referrer and tab title and use the existing task defaults, duplicate detection, and scheduler. It SHALL display short on-page feedback distinguishing task admission, a duplicate URL (naming whether a retained task or download history caused the skip, with the Option+Shift+Click override hint for history), and submission failure.

#### Scenario: Accepted download
- **WHEN** the user Option-clicks an eligible link and admission succeeds
- **THEN** the extension creates exactly one task, starts or queues it normally, and confirms it was added

#### Scenario: Duplicate or failure
- **WHEN** the submitted link is already retained or the extension cannot add it
- **THEN** the page shows the corresponding feedback and never reports that a new task was added

#### Scenario: Link matches a retained task
- **WHEN** the user clicks a link whose URL matches a downloading, queued, saving, or paused task
- **THEN** the page feedback says the link is already in the manager in that state and was ignored
- **AND** it does not suggest Option+Shift+Click

#### Scenario: Link matches download history
- **WHEN** the user clicks a link whose URL matches blocking download history and no retained task
- **THEN** the page feedback says the link was downloaded before
- **AND** it tells the user that Option+Shift+Click downloads it again
