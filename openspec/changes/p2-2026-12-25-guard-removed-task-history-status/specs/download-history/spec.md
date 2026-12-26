# Spec Delta

## ADDED Requirements

### Requirement: A removed task whose file was published keeps its downloaded status
When a task is removed while its completion is still being committed, and its file was already published, the task's history row MUST end as `downloaded`. Removal MUST NOT change that status to `failed`.

#### Scenario: Removal during the final commit after publication
- **WHEN** a direct-storage task publishes its file and a removal lands before its `completed` state is committed
- **THEN** its history row ends as `downloaded`
- **AND** the row's `completedDate` reflects the completion

#### Scenario: Removal before publication still fails the row
- **WHEN** an incomplete task is removed before its file is published
- **THEN** its history row ends as `failed`
