# Spec Delta

## Purpose

Keep Firefox extension entry points functional across background restarts and verify compatibility before distributing a Manifest V3 build.

## ADDED Requirements

### Requirement: Browser events wake the background

The extension SHALL handle enabled extension menu commands and browser events after Firefox unloads the background page. Extension menu entries SHALL remain unique across unloads, reloads, and settings changes.

#### Scenario: A menu command is invoked after idle unload

- **WHEN** a user invokes an extension menu command after Firefox unloads the background page
- **THEN** the background wakes and dispatches the command once
- **AND** menus contain one entry per configured command

### Requirement: MV3 compatibility before cutover

MV3 distribution SHALL require browser verification of supported toolbar, sidebar, page scanning, and download flows on Firefox Release and the supported ESR. Download verification SHALL cover interception, resume, and save across background unload and browser restart.

#### Scenario: The migration candidate has a behavioral regression

- **WHEN** a required browser flow fails in the MV3 candidate
- **THEN** the shipping manifest remains MV2 and the failing flow is reported
