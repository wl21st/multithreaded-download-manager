# Tasks

## 1. Confirm the code matches the intended behavior

- [x] 1.1 Check that the download and stored `url` use the incoming URL, and that deduplication uses `normalizedUrlKey`. Verified in `src/background/download-history.ts` (`recordTaskCreated` and `buildHistoryRecord`) and the #22 requirements.
- [x] 1.2 Confirm the option-click smoke expects the incoming URL. Verified: the smoke passes on the current tree with the incoming URL expected.

## 2. Update the spec

- [x] 2.1 Remove the #19 sanitize requirement from `download-url-admission` (REMOVED delta).
- [x] 2.2 Add the General options control requirement (ADDED delta).
- [x] 2.3 Validate the change and archive it to sync the main spec.

## Workflow follow-up

- Verify the archived result: the main spec should have no "Sanitize invalid repeated-question-mark" requirement.
