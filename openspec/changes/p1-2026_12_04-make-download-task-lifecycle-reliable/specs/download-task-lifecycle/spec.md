# Spec Delta

## Purpose

Keep each download's task state consistent with its active operations and its storage result during cancellation, retry, and restart.

## ADDED Requirements

### Requirement: Preserve transfer URLs across retry and recovery

Retries and resumed network operations SHALL use the original submitted URL before a real redirect or the unnormalized effective URL after a redirect, as specified by `download-url-admission`. The submitted URL SHALL remain persisted separately. Repeated-query-normalized duplicate keys MUST NOT be used as transfer or recovery targets.

#### Scenario: Retry or restore a task with a compounded URL

- **WHEN** a failed or interrupted task with repeated query suffixes needs another network request
- **THEN** that request retains the applicable unnormalized submitted or effective URL
- **AND** the normalization setting cannot change the requested resource

### Requirement: Exclusive task operation ownership

Task operations SHALL settle once. Reset, removal, or cancellation SHALL invalidate work belonging to the superseded operation, and cleanup SHALL wait for owned writes to finish or be cancelled.

#### Scenario: An older callback arrives after reset

- **WHEN** a callback from an older transfer arrives after the user resets or removes the task
- **THEN** the callback does not recreate the task, rewrite its cleared data, or change its terminal status

### Requirement: Recover native publication after interruption

A successfully published native file SHALL remain associated with the task after extension or helper interruption. Retries and startup recovery SHALL reconcile by durable task identity and shall only report completion for the verified file.

#### Scenario: The helper reply is lost

- **WHEN** the helper publishes a file and disconnects before Firefox records the result
- **THEN** reopening the task reconciles the existing file and restores its completed-file actions
- **AND** no extra payload request or duplicate destination file is created

#### Scenario: A publication result cannot be verified

- **WHEN** recovery evidence is missing or inconsistent with the destination
- **THEN** the task reports a recovery error without replacing the destination or marking completion

### Requirement: Settle legacy browser exports

While Firefox export remains supported for legacy tasks, task finalization SHALL reconcile the registered download with Firefox's current download state and settle consequential asynchronous failures.

#### Scenario: Completion precedes waiter registration

- **WHEN** Firefox completes a legacy export before the extension registers its waiter
- **THEN** the existing download state is reconciled and the task leaves the saving state once
