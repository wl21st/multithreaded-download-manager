# Spec Delta

## ADDED Requirements

### Requirement: Pipeline and batch admission history lookups

Admission history lookups SHALL issue composite-index point requests concurrently within a single `readonly` transaction rather than awaiting each status and index sequentially. When checking multiple candidate URL sets in one batch, the store SHALL flush pending writes once, deduplicate unique lookup keys across the batch, execute the composite-index lookups inside one `readonly` transaction, and map matching blocking statuses and downloaded keys back to each candidate.

#### Scenario: Single candidate lookup runs concurrently in one transaction

- **WHEN** admission checks a candidate with one or more URL keys (such as submitted and final URLs)
- **THEN** all required composite-index requests across blocking statuses (`downloaded`, `queued`, `downloading`, `paused`) and both raw or normalized indexes are queued concurrently inside a single `readonly` transaction
- **AND** the returned blocking `statuses` preserve the canonical blocking-status order and `downloadedKeys` contains only matching keys with status `downloaded`

#### Scenario: Batch lookup deduplicates keys and shares one transaction

- **WHEN** admission checks a batch containing multiple URL candidates, including repeated or redirected URLs
- **THEN** the store awaits pending writes once, opens one `readonly` transaction, queries each unique key once across the blocking-status composite indexes, and returns exact per-candidate matches
- **AND** failed-only history records do not produce blocking statuses

#### Scenario: Exclusion filter applies accurately in pipelined and batch lookups

- **WHEN** a lookup specifies an excluded history record ID (`excludeId`)
- **THEN** a candidate key matches a blocking status only if at least one matching index key differs from `excludeId`
