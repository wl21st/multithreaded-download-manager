# Spec Delta

## Purpose

Organize download settings so common choices are easy to scan while advanced controls remain discoverable, accessible, and fully functional.

## ADDED Requirements

### Requirement: Progressive disclosure of advanced settings
The Options page SHALL present common queue and filename choices without requiring users to open an advanced section, and SHALL place less-common host-specific and filename-template controls in clearly labeled expandable sections that are collapsed by default.

#### Scenario: Common settings remain directly visible
- **WHEN** a user opens the Options page with its default state
- **THEN** the global simultaneous-download limit and common filename-template preset remain visible without expanding an advanced section

#### Scenario: Advanced settings can be opened
- **WHEN** a user needs to configure a per-host queue limit or less-common filename-template behavior
- **THEN** the user can locate and expand a clearly labeled section containing the relevant controls

### Requirement: Advanced settings remain accessible
Expandable advanced settings SHALL be operable using the keyboard and expose their expanded or collapsed state to assistive technology.

#### Scenario: Keyboard operation and state announcement
- **WHEN** a keyboard user focuses and activates an advanced-settings disclosure control
- **THEN** the section opens or closes and the control communicates its current expanded state

### Requirement: Settings behavior is preserved during reorganization
Reorganizing settings SHALL preserve existing setting keys, values, defaults, validation, and runtime effects; expanding or collapsing a section MUST NOT modify a setting value.

#### Scenario: Existing settings survive a layout change
- **GIVEN** valid global and per-host queue limits and filename-template settings are saved
- **WHEN** the user opens the reorganized Options page and expands or collapses advanced sections
- **THEN** the saved values remain unchanged and continue to affect queue scheduling and filename resolution as before
