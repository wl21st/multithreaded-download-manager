# Design

## Collect reasons without choosing a winner

Keep the existing URL comparison and ordinary blocking rules. A rejected entry carries a list of distinct facts:

| Match | Detail |
| --- | --- |
| Retained task | Each matching state: queued, downloading, saving, or paused |
| In-flight submission | The URL is already being checked or added, including by another entry in this batch |
| Download history | Each matching blocking status: downloaded, queued, downloading, or paused |
| Retained completion | The task completed, but its history is unconfirmed or could not be checked |

Look at both submitted and effective URL keys as today. Deduplicate identical facts, avoid implying a missing history lookup proved anything, and do not expose the matched tasks or history records. A completed task confirmed by a matching downloaded record is already covered by that history fact. A failed task or failed history record alone does not block.

Use the existing early admission checks and reservation lifecycle. Enrich a rejection with other available facts without making a present live task or reservation depend on a successful history lookup. A claim by another entry still explains a same-batch skip even if that entry later fails or is itself skipped. A history-only override does not report history as a blocker.

## Use one explicit action

The shared task form keeps each skipped entry visible with its reasons and a single **Download anyway** button. The button resubmits that entry alone, preserving the options, start mode, and batch position captured when it was submitted. Other listed entries stay as they were. Successful entries disappear; real creation failures retain the existing retry flow. A dialog with nothing left to review closes.

Carry a separate, explicit override for that one attempt. It bypasses duplicate checks, including live tasks and existing reservations, without cancelling or replacing other tasks or releasing another submission's reservation. The override holds its own reservation while it creates, so an ordinary request for the same URL is reported as a pending submission until it finishes. The rest of the scheduler, validation, and creation path still applies. Keep the existing history-only checkbox and shortcut semantics. For a duplicate edit, use **Apply anyway** for the same one-shot authorization and retain the unsaved changes while the user decides. Capture conflict facts where the rejection occurs; do not turn an unrelated edit refusal into a duplicate.

## Reuse reporting

Use shared localized descriptions across dialogs, notifications, and webpage feedback. Preserve the reason list through the direct-click reply. A grouped notification counts each skipped entry once in the total and once under each applicable reason; the reason counts can overlap. Send one skip notification per submission and omit URLs from it.

Direct actions keep their current behavior of not opening a dialog automatically. Their feedback points to the existing download options or Add dialog to review the URL and choose **Download anyway** if it is still blocked. The monitor pre-check uses the same reporting. Ordinary Option-click still opens options; plain click still submits directly when enabled; Option+Shift+Click retains its configured history-only behavior.
