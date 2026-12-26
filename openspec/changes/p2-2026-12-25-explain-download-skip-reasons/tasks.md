# Tasks

## 1. Admission and result contracts

- [x] 1.1 Replace the single-state selection with a list of distinct matching reasons. In `tests/unit/url-admission.test.ts`, cover multiple task states, more than one history status, a live task plus history, reservations within a batch, and unavailable history. The earlier `taskState` and `SkipInfo` commits are partial work for this revised contract.
- [x] 1.2 Carry reason lists through creation, edit, and admission pre-check results. Verify that edits exclude their own URL records and that unrelated refusals never become duplicate results.
- [x] 1.3 Implement a separate one-entry duplicate override. Test active-task and in-flight overrides, preservation of other reservations, and unchanged behavior for the history-only option and ordinary submissions.

## 2. Reporting

- [x] 2.1 Add shared reason descriptions and group skip notifications without URL text. Test that one entry can appear in several reason groups while contributing only once to the total, and verify locale parity.
- [x] 2.2 Wire reporting into batch creation, direct context-menu actions, the monitor pre-check, and the edit path. Verify mixed batches still admit eligible entries and report all skipped entries in one skip notification.
- [x] 2.3 Carry the exact reasons into direct webpage feedback and point users to download options for review. Test the existing direct and options gestures, including their history-only shortcuts.

## 3. Per-entry controls

- [x] 3.1 Keep skipped entries visible in Add, Create, and opened Monitor dialogs, with one **Download anyway** action per entry. Test skip-only submissions, mixed results, and preservation of the other entries, original options, start mode, and batch position on retry.
- [x] 3.2 Keep a duplicate edit open with the reasons and one **Apply anyway** action. Test that declining changes nothing and proceeding applies only that edit.
- [x] 3.3 Verify that successful entries are cleared, creation failures can still be retried, and the dialog closes when there is nothing left to review.

## 4. Verification

- [x] 4.1 Run `npm run check` and `openspec validate p2-2026-12-25-explain-download-skip-reasons --strict`. Run the Spec-axis review against these revised artifacts.
- [x] 4.2 Exercise the workflow in Firefox with a URL matching a paused task and a downloaded history record, a repeated URL in one batch, and a direct webpage skip. Verify that explicit overrides preserve the existing task and original submission options. Evidence: `scripts/firefox-skip-reasons-e2e.py` (Run line in its header) passed 15/15 checks on Firefox 162.0.2 with the build from this change.

## Workflow follow-up

- Add a changelog entry under the release PR, per the repository release workflow.
- Archive the change after review.
