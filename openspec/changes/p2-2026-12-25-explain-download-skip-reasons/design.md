# Design

## Context

See proposal.md for motivation and the specs for requirements.

- `DuplicateUrlGuard` (`src/common/url-admission.ts`) already returns a reason (`transient-active`, `in-flight`, `history`, `completed-unpersisted`, `completed-fallback`) and, for history, the record status. `ignoreHistory` bypasses `history` and both `completed-*` reasons but never `transient-active` or `in-flight`.
- `Task.admitTasks` maps every refusal to `{ outcome: 'duplicate' }`, which discards the reason. `TaskCreationResult` and `TaskEditResult` carry no payload for it.
- Duplicate-reporting call sites: `Task.createAdmittedBatch` (count-only notification), `Task.editDataAdmitted`, `monitor.ts` (`Task.isDuplicateUrl` returns a boolean), `webpage-menu.ts` (`task-duplicate`), and `background/option-click-download.ts`, which sends only the outcome string back to the content script.
- `task-form.ts` renders only `failed` results. A `duplicate` result closes the dialog. The "Ignore download history" checkbox is hidden while editing (`.if-not-editing`).
- `tests/unit/monitor-and-locales.test.ts` enforces key and placeholder parity across all seven locales.

## Goals / Non-Goals

**Goals:**
- One reason model flows from the guard to every message surface without each surface re-deriving it.
- Message wording and grouping live in one pure module, so they are unit-testable and not duplicated per surface.

**Non-Goals:**
- Changing what counts as a duplicate, or the guard's blocking rules.
- Surfacing the matching task or history record itself (id, filename, date). The reason class and state/status are enough.
- Persisting skip reasons anywhere.

## Decisions

### D1: Duplicate results carry a `skip` object

`TaskCreationResult` and `TaskEditResult` become `{ outcome: 'duplicate'; skip: SkipInfo }`, with:

```
SkipInfo = {
  reason: 'task' | 'in-flight' | 'history' | 'recent-completed'
  taskState?: 'queued' | 'downloading' | 'saving' | 'paused'   // reason === 'task'
  historyStatus?: 'downloaded' | 'queued' | 'downloading' | 'paused'   // reason === 'history'
  overridable: boolean    // true for 'history' and 'recent-completed'
}
```

The guard decision gains `taskState` on `transient-active`. The active-key set becomes a map from key to state; if several tasks match, the most progressed state wins (`downloading` > `saving` > `queued` > `paused`). A pure mapper converts a guard decision into `SkipInfo`. `completed-unpersisted` and `completed-fallback` both become `recent-completed`, because the user cannot distinguish them and both are bypassed by `ignoreHistory`.

Alternatives considered:
- Return the raw guard decision across the RPC boundary. This leaks guard internals (`keys`) and ties the UI to internal reason names.
- A `message` string in the result. Messages would be localized in the background page, and the dialog could not decide on an override button without parsing text.

### D2: Messages come from one pure module with per-reason locale keys

A new module `src/common/skip-reason.ts` exposes:
- `describeSkip(skip, context)`: the single-entry message, where `context` is `notification`, `dialog`, `edit`, or `webpage` and selects the override hint wording.
- `summarizeSkips(skips)`: the grouped notification text, e.g. "2 already downloading; 3 skipped (downloaded before). <hint once>".

Each reason and state has its own locale key (downloading, queued, saving, paused, in-flight, history-downloaded, history-unfinished, recent-completed), and each hint variant has its own key (dialog checkbox, webpage Option+Shift+Click, and edit guidance). Counts use `$1`. All keys go into all seven locales to satisfy the parity test.

Alternatives considered:
- One generic key with the reason as `$2`. This is untranslatable word-by-word.
- Per-surface inline strings. This duplicates the wording and drifts.

Edit dialog: the "Ignore download history" checkbox does not exist while editing, so the edit hint tells the user to delete the history entry or add the URL as a new download with "Ignore download history", instead of naming the checkbox.

### D3: Notifications are grouped per submission and sourced from the results

`createAdmittedBatch` collects the `skip` of every duplicate result and sends one notification through `summarizeSkips`. `notifyDuplicates` takes a list of `SkipInfo` instead of a count, so `editDataAdmitted` and `monitor.ts` pass a single-element list. `Task.isDuplicateUrl` is replaced by a check returning `SkipInfo | undefined`. The notification is still sent for dialog submissions, including those where the dialog stays open, so the "one notification per submission that skipped" rule has no exceptions.

For the synchronous `editData` conflict path, which only knows a conflict exists, `editDataAdmitted` re-runs the guard check on failure to obtain the reason and falls back to a generic `task` skip.

### D4: The webpage feedback keeps string outcomes but splits duplicates

`WebpageMenuOutcome` keeps `task-duplicate` and gains a `skip` field. The runtime message reply in `background/option-click-download.ts` is still a string, to avoid changing the content-script protocol shape: it returns `task-duplicate-active` for `task`, `in-flight`, and `task-duplicate-history` for the overridable reasons, and `task-duplicate` is the fallback for an unknown value. The content script maps the three to three locale keys, and unknown outcomes still map to the failure message.

Alternative: reply with an object. This changes a cross-context message contract and the existing content-script tests for little gain.

### D5: Dialog keeps per-entry state for listed skips

`task-form.ts` keeps its list of unresolved entries keyed by batch position, each marked `failed`, `skipped-overridable`, or `skipped-final`. A submission replaces only the entries it submitted, so a "Download anyway" resubmission of one entry does not drop the others.

- `failed` entries keep the existing retry behavior and original admission options.
- `skipped-overridable` entries render the reason and a "Download anyway" button that resubmits only that entry through the same `submit` path with `{ ignoreHistory: true }`, the same form options, and the same `inum`.
- `skipped-final` entries (task or in-flight reasons) render the reason with no button.
- The dialog closes when no `failed` or `skipped-overridable` entry remains. It also stays open after a "Download anyway" resubmission that returns any skip, so the user sees why it was refused. A first submission that contains only task-based skips closes as before, and the notification reports them.

Alternative: one "Download all anyway" button. This is a possible follow-up and is not in the specs.

## Risks / Trade-offs

- [Existing tests assert the bare `{ outcome: 'duplicate' }`] → Update about 31 assertions to include `skip`; add a helper in the tests rather than loosening `deepEqual`.
- [A mapper that drops a guard reason would silently show the wrong message] → Make the mapper an exhaustive switch over the guard's reason union, so adding a reason fails typecheck.
- [Notification length for many reasons] → At most four groups plus one hint. Firefox truncates, and the hint comes last, so the counts survive.
- [Dialog state is more complex than a flat failure list] → Keep the entry model in one small structure with unit tests on result-to-entry mapping, and avoid reading state back from the DOM.
- [Locale quality for six non-English locales] → Short, literal strings that reuse the wording of existing keys (`historyOverrideStarted`, `ignoreDownloadHistory`).

## Migration Plan

No data or storage migration. The RPC result shape is internal to the extension, and the background and UI pages ship together. Rollback is reverting the change.
