# Spec Delta

## Purpose

Validate and migrate stored download records and acknowledge state changes only when their persistence guarantees are met.

## ADDED Requirements

### Requirement: Isolate malformed saved records

Saved records SHALL be individually validated and migrated with versioned, repeatable changes. A malformed or unsupported record SHALL remain recoverable without blocking valid tasks.

#### Scenario: Old and malformed tasks coexist

- **WHEN** startup finds a valid older task and a malformed record
- **THEN** the older task loads after migration and the malformed record is retained with a recoverable diagnostic

### Requirement: Acknowledge committed transactions

A consequential write SHALL report success only after its transaction completes. An aborted write SHALL report failure even if its request had already reported success.

#### Scenario: A successful request is followed by transaction abort

- **WHEN** IndexedDB aborts a task metadata transaction after request success
- **THEN** the task does not report that metadata as committed
- **AND** the caller receives a recoverable error

### Requirement: Persist migration before cleaning the source

A staged task's source bytes SHALL remain available until the native destination data and the new browser task record are durably committed.

#### Scenario: The new migration record cannot be committed

- **WHEN** destination data is prepared and the transaction storing the new task record fails
- **THEN** the original task record remains usable with its staged bytes
- **AND** recovery can reconcile the prepared destination before any new migration attempt
