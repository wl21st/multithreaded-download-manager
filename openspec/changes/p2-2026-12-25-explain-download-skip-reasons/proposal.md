# Proposal

## Why

When a submission is skipped as a duplicate, every surface says the same thing ("Skipped $1 duplicate download URL(s)" or "This link is already in Download Manager"). The admission guard already knows why (a live task, an in-flight request, or persistent history), but the reason is discarded before it reaches the user. Users cannot tell "already downloading" from "downloaded last month", and are never told that history skips can be overridden.

## What Changes

- The duplicate result carries the skip reason: an active or queued task (with its state), a concurrent in-flight submission, or a history or session-completed match (with its history status), and whether the skip can be overridden.
- Notifications, the webpage feedback toast, the monitored-download pre-check, and the edit-task dialog show reason-specific messages instead of the generic duplicate text.
- A skip caused by a live task states the task is already downloading, queued, saving, or paused and was ignored, and offers no override.
- A skip caused by history states that the URL was downloaded before (or has an unfinished history record) and tells the user how to override: the "Ignore download history" checkbox in dialogs, or Option+Shift+Click on a link.
- Add, Create, and Monitor dialogs stay open on a history skip, list the entry with its reason, and offer a per-entry "Download anyway" action that resubmits only that entry with history override and its original options and batch position. Task-based skips do not keep the dialog open.
- The per-submission notification remains a single notification, grouped by reason with counts, no URL text, and one override hint when any history skip is included.

Out of scope: duplicates discovered only after redirects (see `p2-2026-12-21-study-download-deduplication`), changing which URLs are considered duplicates, and any global setting to disable history checks.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `download-url-admission`: "Report skipped URLs once per submission" changes from a count-only notification to a reason-grouped one. New requirements cover the reason-bearing duplicate result, reason-specific messages, and dialog behavior for skipped entries.
- `webpage-download-menu`: "Shortcut uses direct link admission and feedback" must distinguish an active-task skip from a history skip in the on-page feedback.

## Impact

- `src/common/url-admission.ts`, `src/common/task-data.ts`: result shape.
- `src/background/task.ts` (`admitTasks`, `createAdmittedBatch`, `notifyDuplicates`, `editDataAdmitted`, `isDuplicateUrl`), `background/monitor.ts`, `background/webpage-menu.ts`.
- `src/content/option-click-download.ts`, `src/dialog/task-form.ts`, `src/dialog/edit.ts`.
- `src/_locales/*/messages.cson`: new message keys in all seven locales.
- Unit and integration tests for the guard, `createAdmittedBatch`, and webpage-menu outcomes.
