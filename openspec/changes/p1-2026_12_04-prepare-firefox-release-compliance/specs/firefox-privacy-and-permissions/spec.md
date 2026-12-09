# Spec Delta

## Purpose

Align Firefox feature permissions, private-window behavior, and data disclosures with the actual behavior of each distributed build.

## ADDED Requirements

### Requirement: Accurate data disclosure and consent

A distributed build SHALL declare its data handling according to Mozilla's applicable taxonomy and provide required disclosures and consent. The review SHALL cover websites and the local native companion when included.

#### Scenario: A release introduces a companion host

- **WHEN** a release includes a native companion or changes what it receives
- **THEN** its data and purposes are reflected in the review record, applicable manifest declaration, and user disclosures
- **AND** data subject to consent is transferred only after the applicable consent is in effect

### Requirement: Feature-scoped access

The extension SHALL request permissions needed by shipped features. Global monitoring and clipboard reads SHALL follow explicit user actions. Features with optional access SHALL handle denial and removal without interrupting unrelated features.

#### Scenario: Optional access is revoked

- **WHEN** a user revokes access required for a selected site or the monitoring feature
- **THEN** the affected operation is skipped or stopped and the user can see how to restore access
- **AND** actions independent of that access remain available

#### Scenario: The address dialog opens

- **WHEN** a user opens the address dialog
- **THEN** clipboard contents are read only after the user invokes Paste

### Requirement: Private-window access

The distributed extension SHALL disable private-window access while download tasks and logs use regular-profile persistence.

#### Scenario: A private window is active

- **WHEN** a user opens Firefox Private Browsing
- **THEN** the extension does not offer its private-window workflow or persist activity from the private window
