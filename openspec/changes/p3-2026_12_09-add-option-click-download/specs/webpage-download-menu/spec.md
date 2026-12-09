# Spec Delta

## ADDED Requirements

### Requirement: Optional macOS Option-click download
The extension SHALL offer an off-by-default macOS Interface option for Option-left-click on HTTP(S) links in eligible webpages. It SHALL handle a trusted primary mouse click with Option as the sole modifier and respect a page handler that cancelled the click. The option SHALL explain that enabling it gives the shortcut precedence over Firefox’s optional Option-click Save Link action on eligible links.

#### Scenario: First use and disabling the shortcut
- **WHEN** the option is off, including on an existing profile without the setting
- **THEN** the extension does not intercept Option-click
- **AND** disabling the option also stops interception in pages with an already loaded shortcut handler

#### Scenario: Enabling on macOS
- **WHEN** the user enables the option and opens or reloads an eligible webpage
- **THEN** a trusted Option-left-click on a valid HTTP(S) link invokes Download now without following the link or opening the options popup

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
