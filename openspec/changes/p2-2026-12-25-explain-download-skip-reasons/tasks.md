# Tasks

## 1. Reason model in the admission guard

- [x] 1.1 Add `taskState` to the `transient-active` decision in `src/common/url-admission.ts` (most progressed state wins when several tasks match) and extend `tests/unit/url-admission.test.ts` to assert the state for downloading, saving, queued, and paused matches; verify with `npm test`
- [ ] 1.2 Add `SkipInfo` and a decision-to-`SkipInfo` mapper (exhaustive switch over the guard reason union; `completed-unpersisted` and `completed-fallback` map to `recent-completed`; only `history` and `recent-completed` are overridable) in `src/common/task-data.ts` and `src/common/url-admission.ts`, with unit tests per reason; verify by deleting a case locally and confirming `npm run typecheck` fails
- [ ] 1.3 Change `TaskCreationResult` and `TaskEditResult` to `{ outcome: 'duplicate'; skip: SkipInfo }`, pass the skip through `Task.admitTasks`, and update the existing `{ outcome: 'duplicate' }` assertions in `tests/`; verify `npm run typecheck` and `npm test` pass

## 2. Message module and locales

- [ ] 2.1 Add `src/common/skip-reason.ts` with `describeSkip(skip, context)` and `summarizeSkips(skips)` covering the task-state, in-flight, history-downloaded, history-unfinished, and recent-completed reasons and the dialog, webpage, and edit hint variants; verify with new unit tests for each reason, the absence of an override hint on task and in-flight skips, one hint per grouped summary, and no URL text
- [ ] 2.2 Add the new message keys to `src/_locales/en/messages.cson` and the six other locales; verify `npm run lint` (regenerates messages) and the locale parity test in `tests/unit/monitor-and-locales.test.ts` pass

## 3. Background notification paths

- [ ] 3.1 Make `Task.notifyDuplicates` take a list of `SkipInfo` and have `createAdmittedBatch` send one grouped notification via `summarizeSkips`; verify with an integration test in `tests/integration/background-rpc.test.ts` for a mixed batch (new, task-skipped, history-skipped) producing one notification with per-reason counts and one override hint
- [ ] 3.2 Replace `Task.isDuplicateUrl` with a check returning `SkipInfo | undefined`, use it in `src/background/monitor.ts` for a reason-specific notification, and update the monitor tests; verify a monitored URL with a downloaded history record yields the history message with the hint, and one with an active task yields no hint
- [ ] 3.3 Return the skip from `Task.editDataAdmitted` (re-running the guard on the synchronous conflict path) and show `describeSkip(..., 'edit')` in `src/dialog/edit.ts` instead of the generic string; verify with edit-dialog tests for a history match and for another task's URL

## 4. Webpage link feedback

- [ ] 4.1 Add `skip` to the `task-duplicate` outcome in `src/background/webpage-menu.ts` and reply `task-duplicate-active` or `task-duplicate-history` from `src/background/option-click-download.ts`; verify with `tests/unit/webpage-menu.test.ts` for both outcomes and the fallback
- [ ] 4.2 Map the new outcomes in `src/content/option-click-download.ts` to reason-specific feedback keys (history feedback mentions Option+Shift+Click, active-task feedback does not); verify with `tests/unit/option-click-download.test.ts`

## 5. Dialog skipped-entry list

- [ ] 5.1 Refactor `src/dialog/task-form.ts` to keep unresolved entries keyed by batch position (`failed`, `skipped-overridable`, `skipped-final`) and render duplicate results with their reasons in `src/dialog/task-form.pug` and `.styl`; verify with a unit test mapping mixed results to entries and the dialog staying open only per D5
- [ ] 5.2 Add the per-entry "Download anyway" button that resubmits only that entry with `{ ignoreHistory: true }`, its original form options, and its `inum`, leaving other listed entries unchanged; verify in `tests/unit/dialog-history-override.test.ts` that other entries remain and a resubmission that meets an active task lists the task reason with no button
- [ ] 5.3 Confirm the dialog closes when every entry is created, that a first submission containing only task skips closes, and that the failed-entry retry still uses the original admission options; verify with `tests/unit/dialog-create-and-form.test.ts`

## 6. Final verification

- [ ] 6.1 Run `npm run check` and `openspec validate p2-2026-12-25-explain-download-skip-reasons --strict`, and confirm both pass
- [ ] 6.2 Manually verify in Firefox (`npm run build`, load `dist`): re-submit a downloading URL, a queued URL, and a previously downloaded URL from the Add dialog, a context-menu action, and Option-click; confirm the messages and the "Download anyway" flow match the specs

## Workflow follow-up

- Add a changelog entry under the release PR, per the repository release workflow.
- Archive the change after review.
