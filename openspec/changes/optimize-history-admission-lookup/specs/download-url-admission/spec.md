# Spec Delta

## ADDED Requirements

### Requirement: Batch persistent history lookup during batch admission

During batch admission, when the persistent history source supports batch lookup, the manager SHALL resolve history blockers for all candidate entries through one batched lookup while keeping per-entry synchronous reservation, `excludeHistoryId`, and error-fallback semantics unchanged.

#### Scenario: Multi-entry batch performs one history lookup

- **WHEN** a batch of multiple URLs is submitted for admission and the history source exposes batch lookup
- **THEN** the manager invokes the batch lookup once for the batch instead of once per entry
- **AND** each entry receives the exact same duplicate or allow decision and reason list as individual evaluation

#### Scenario: Fallback when batch lookup is unavailable

- **WHEN** a history source does not implement batch lookup
- **THEN** batch admission falls back to per-entry `findBlockingMatches` without changing admission results

#### Scenario: History error during batch lookup degrades per entry

- **WHEN** the batched history lookup rejects with an error
- **THEN** the manager reports the error once via the configured error callback
- **AND** retains live-task, in-flight, and completed-fallback checks for every entry in the batch without claiming unverified history matches
