# Spec Delta

## Purpose

Ensure that parallel and resumed HTTP transfers write the requested bytes from one representation, regardless of the storage backend.

## ADDED Requirements

### Requirement: Validate partial responses before writing

A ranged response SHALL match the requested byte interval and the expected complete representation length before any response bytes are assigned to that interval. The task SHALL verify the received byte count and mark an interval complete only when all expected bytes have arrived.

#### Scenario: Same length at the wrong offset

- **WHEN** a partial response has the expected body length and declares a different start offset
- **THEN** its bytes are rejected before writing and the task reports an invalid range

#### Scenario: A range body ends early

- **WHEN** a valid partial response terminates before its declared length
- **THEN** the interval is not marked complete and the task retries or reports an incomplete transfer

### Requirement: Reuse bytes only for the same representation

Parallel requests and restarted transfers SHALL establish that their responses belong to the same representation using a persisted strong validator and a compatible byte encoding. Duplicate-admission matching keys MUST NOT be used as a transfer URL or as evidence of representation identity: range, retry and restart requests use the applicable unnormalized submitted or actual effective URL. Existing partial data SHALL remain intact when the representation changes or its identity cannot be established.

#### Scenario: Conditional range returns a full response

- **WHEN** a resumed range request returns a full response after a representation change
- **THEN** the full response is not appended to the partial file
- **AND** the task offers an explicit restart

#### Scenario: A legacy partial task has no validator

- **WHEN** an existing task with partial bytes lacks a usable validator
- **THEN** the task preserves its bytes and requires an explicit restart before requesting replacement payload

### Requirement: Single-response fallback

When a new task cannot establish safe cross-request identity, it SHALL use one response for the payload. An interruption on that path SHALL require a restart from the beginning.

#### Scenario: A new transfer has a weak validator

- **WHEN** a server advertises ranges and provides only a weak validator
- **THEN** the new transfer uses one response without enabling parallel or offset-resume requests
