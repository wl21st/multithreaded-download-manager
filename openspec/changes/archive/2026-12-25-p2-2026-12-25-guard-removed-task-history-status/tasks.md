# Tasks

## 1. Reproduce the late write

- [x] 1.1 Reproduce a late status write after removal. Verified: with a stalled commit and a removal during the stall, the history row ends as `downloaded` on the current code. The reproduction stubbed the commit, so it shows ordering only.
- [x] 1.2 Identify the writer in the real lifecycle. Verified by code reading: the completion commit in `runFinalization` is the only terminal write that can land after removal. The file is published before that commit, so the status is truthful.

## 2. Decide the outcome

- [x] 2.1 Decide whether a removed task whose file was published keeps `downloaded`. Decided: yes, as recommended.
- [x] 2.2 If yes, archive this change with the spec delta as written. Kept the spec delta as written. Archiving is a separate step and has not been run.

## 3. Verification

- [x] 3.1 If the decision is yes, add a faithful integration test that publishes a file through `finalizeDirectFile`, removes the task during its final commit, and asserts `downloaded`. Added to `tests/integration/direct-task-lifecycle.test.ts` ("keeps a removed task downloaded in history when its file was published before removal"). It passes on the current code, so it locks in the current behavior rather than a new fix.

## Workflow follow-up

- Archive the change after the decision is recorded.
- Verify the archived result.
