# Spec Delta

## Purpose

Define the supported Firefox desktop baseline and preserve the extension's entry points and user-initiated page scanning on that baseline.

## ADDED Requirements

### Requirement: Tested desktop baseline

The manifest and support documentation SHALL declare a Firefox desktop minimum backed by testing on the current ESR baseline at adoption and on current Firefox Release. Android support claims SHALL reflect separately verified capabilities.

#### Scenario: Desktop compatibility is verified

- **WHEN** a release raises the Firefox desktop minimum
- **THEN** the minimum matches the documented desktop floor and the floor and current Release pass desktop smoke tests
- **AND** Android is documented according to its own verification status

### Requirement: Desktop extension entry points

Users SHALL be able to open the panel in the supported popup, tab, window, and sidebar modes and open creation and edit dialogs without relying on a clipboard probe.

#### Scenario: Dialog opens with clipboard access unavailable

- **WHEN** a user opens a panel window or edit dialog without clipboard access
- **THEN** its contents render and remain usable

### Requirement: User-initiated page scanning

The extension SHALL return links or media from accessible frames of the selected tab when the user requests a scan. It SHALL report inaccessible pages or frames without discarding usable results.

#### Scenario: A page contains frames with different access

- **WHEN** a user scans a page with at least one accessible frame and one inaccessible frame
- **THEN** the extension returns results from accessible frames and indicates incomplete access
