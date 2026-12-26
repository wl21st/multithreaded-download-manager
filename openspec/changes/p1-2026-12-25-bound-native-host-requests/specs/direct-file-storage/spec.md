# Spec Delta

## ADDED Requirements

### Requirement: Bounded native-host request time
Every native-host request other than the interactive folder picker MUST complete or fail within a bounded time. When the bound expires, the request MUST fail with a timeout error, the helper connection MUST be torn down so the helper closes its open sessions, and each affected transfer MUST report an actionable error. Transfers interrupted this way MUST remain resumable from their durable checkpoint. A reply that arrives after its request timed out MUST be ignored.

#### Scenario: Quick command never answers
- **WHEN** a quick native-host request such as `openTask`, `writeChunk`, or `checkpoint` receives no reply within its bound
- **THEN** the request fails with a timeout error
- **AND** the helper connection is torn down
- **AND** the affected transfer reports an error that explains the helper stopped responding

#### Scenario: Pause while the helper is stalled
- **WHEN** a user pauses a direct-storage task while a checkpoint request is unanswered
- **THEN** the pause completes once the bound expires and the transfer is closed
- **AND** the task reports the helper timeout as its error instead of pausing silently
- **AND** its last durable checkpoint is preserved so the task can resume from it

#### Scenario: Long verification or finalization
- **WHEN** `verifyChecksum` or `finalizeTask` is still running after the quick-command bound
- **THEN** the request continues to run until its longer bound expires
- **AND** it is not reported as a timeout before that bound

#### Scenario: Folder picker awaiting the user
- **WHEN** a folder picker is open and the user has not yet chosen a folder
- **THEN** no timeout applies to the picker request

#### Scenario: Late reply after a timeout
- **WHEN** a reply arrives for a request that already timed out
- **THEN** the reply is ignored and does not resolve or reject any other request
