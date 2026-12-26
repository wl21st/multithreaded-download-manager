# Spec Delta

## ADDED Requirements

### Requirement: Single shared transfer open per task
The system MUST serialize transfer-open requests for one direct-storage task. Concurrent callers that need an open transfer MUST share one in-flight open, MUST resolve to the same destination identity (`taskUuid` and partial-file paths), and MUST NOT issue a second native-host open for that task while an open is pending or already established.

#### Scenario: Concurrent first open with no destination
- **WHEN** two callers request an open transfer for a task with no destination at the same time
- **THEN** both callers receive the same destination identity
- **AND** the native host receives exactly one open request for that task

#### Scenario: Concurrent resume while the transfer is closed
- **WHEN** a task with an existing destination has no open transfer and two callers (for example, load and checksum verification) request one at the same time
- **THEN** the native host receives exactly one open request
- **AND** both callers operate on the same open transfer

#### Scenario: Abort while an open is pending
- **WHEN** a transfer abort is requested while an open for the same task is still pending
- **THEN** the abort takes effect after the open completes
- **AND** the transfer is closed and the native host session for that task is aborted
