# Spec Delta

## ADDED Requirements

### Requirement: Optional macOS Option-click download
The extension SHALL offer off-by-default macOS Interface options for plain left-click silent download and Option-left-click options dialog on HTTP(S) links in eligible webpages. It SHALL handle trusted primary mouse clicks and respect a page handler that cancelled the click. The Option-click option SHALL explain that enabling it gives the shortcut precedence over Firefox’s optional Option-click Save Link action on eligible links.

#### Scenario: First use and disabling the shortcuts
- **WHEN** the options are off, including on an existing profile without the settings
- **THEN** the extension does not intercept plain left-click or Option-click
- **AND** disabling either option stops interception for that gesture in pages with an already loaded handler

#### Scenario: Enabling on macOS
- **WHEN** the user enables either option and opens or reloads an eligible webpage
- **THEN** a trusted plain left-click on a valid HTTP(S) link invokes Download now without following the link or opening the options popup when plain left-click is enabled
- **AND** a trusted Option-left-click on a valid HTTP(S) link opens the download options popup without following the link when Option-click is enabled

#### Scenario: Other gestures retain their behavior
- **WHEN** the user clicks with another modifier, an unsupported mouse button, or on a target without an eligible link, or a page cancels the click
- **THEN** the shortcut does not cancel the event or submit a download

### Requirement: Shortcut uses direct link admission and feedback
Option-click SHALL submit the clicked link directly with the source referrer and tab title and use the existing task defaults, duplicate detection, and scheduler. It SHALL display short on-page feedback distinguishing task admission, a duplicate URL, and submission failure.

#### Scenario: Accepted download
- **WHEN** the user Option-clicks an eligible link and admission succeeds
- **THEN** the extension creates exactly one task, starts or queues it normally, and confirms it was added

#### Scenario: Duplicate or failure
- **WHEN** the submitted link is already retained or the extension cannot add it
- **THEN** the page shows the corresponding feedback and never reports that a new task was added
