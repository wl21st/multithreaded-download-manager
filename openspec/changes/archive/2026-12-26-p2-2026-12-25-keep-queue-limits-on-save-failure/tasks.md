# Tasks

## 1. Reproduce the divergence

- [x] 1.1 Extend `tests/unit/shared-state-followups.test.ts` into `tests/unit/queue-limit-options.test.ts` with a bridge whose first save rejects, and verify that the failed host rule is still present in `getState()` on the current code. Verified: the HEAD controller fails the case, with the rule still in `getState()`.
- [x] 1.2 Add a case where a failed global-limit save leaves `getState().globalLimit` at the new value, and verify it fails on the current code. Verified: the HEAD controller fails the global-limit case.

## 2. Commit limits only after a successful save

- [x] 2.1 Add `save-failed` to `QueueLimitValidationReason`, compute next state before saving, and commit on success only, then verify the task 1.1 case reports `save-failed` and `getState()` no longer includes the rule. Verified: the case returns `save-failed` and the rule is absent.
- [x] 2.2 Route all mutating methods through one `CriticalSection`, then verify two concurrent `addHostRule` calls where the first fails leave only the second rule saved. Verified: the concurrent case fails on HEAD and passes now.
- [x] 2.3 Catch save failures in `src/options/options.ts` handlers and show them with `showQueueLimitError` next to the edited field, then verify the existing options unit tests still pass and a new case shows the error for a rejected save. Verified: the handlers are wired and typecheck, and the controller returns `save-failed` for a rejected save, which the handlers map to the message. The Firefox smoke `tests/firefox-queue-limit-save-failure-smoke.py` rejects `browser.storage.local.set` on the options page and checks the global and host-rule messages, the reverted input, unchanged storage, and a later valid save. The message key `queueLimitSaveFailed` is added in `en` and `zh_CN`.

## 3. Regression coverage

- [x] 3.1 Remove the `shared-state-followups` todo case for queue limits once 1.1 is green. Removed.
- [x] 3.2 Run `npm run typecheck` and `npm test`, then verify `queue-limit-options.test.ts` and `queue-limits.test.ts` pass. Verified: typecheck and lint pass, and the full suite passes with 388 passing, 0 failing, and 1 remaining todo (the menu change).

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied.
- Verify the archived result.
