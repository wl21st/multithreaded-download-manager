# download-url-admission Specification

## Purpose

Prevent repeat submissions from creating extra tasks for URLs that are already tracked by the download manager.

## Requirements

### Requirement: Skip URLs already in the manager

By default, the manager SHALL reject a URL matching a retained `queued`, `downloading`, `saving`, or `paused` task, a pending submission, or a `downloaded`, `queued`, `downloading`, or `paused` history record. URLs matching only failed tasks or failed history records SHALL remain eligible. URL matching SHALL ignore fragments and preserve query order. Redirected tasks SHALL retain submitted and final URLs for matching.

#### Scenario: An existing task has the URL

- **WHEN** a submitted URL matches a paused, queued, downloading, or saving task and no explicit duplicate override is supplied
- **THEN** the submission returns a duplicate result without creating a task or starting a transfer for it
- **AND** the existing task keeps its state and settings

#### Scenario: A failed-only URL is submitted again

- **WHEN** a submitted URL matches only retained failed tasks and failed history records
- **THEN** the manager admits a new task and leaves the failed task rows intact

#### Scenario: A URL is blocked by persistent history

- **WHEN** a submitted URL matches blocking history and neither override is supplied
- **THEN** the submission returns a duplicate result without creating a task

#### Scenario: History override bypasses a persistent record

- **WHEN** a submission specifies history override for a URL matching a blocking history record and no retained blocking task or pending submission matches
- **THEN** the manager admits a new task and issues one clear history-override notification without URL text

#### Scenario: History override does not bypass a retained task

- **WHEN** a submission specifies only history override for a URL matching an active, queued, saving, or paused task
- **THEN** the submission returns a duplicate result without creating another task

#### Scenario: A monitored form redirects to a GET download

- **WHEN** a monitored form submission redirects to a GET download URL
- **THEN** the manager uses the final download URL for matching and retains the submitted URL for future matching

#### Scenario: The same URL is submitted concurrently

- **WHEN** two ordinary requests submit the same new URL before its first task finishes initializing
- **THEN** at most one request creates a task

#### Scenario: A redirected task is restored

- **WHEN** a task previously followed a redirect and completed (whether still retained or cleared) and the user submits its original URL after restarting Firefox
- **THEN** the manager skips the original URL unless the user explicitly overrides the applicable duplicate check

#### Scenario: A form produces distinct downloads

- **WHEN** two monitored form submissions to the same URL redirect to different GET download URLs
- **THEN** the manager admits both downloads if neither final URL is already retained or `downloaded` in history

#### Scenario: URLs differ only by fragment or have different queries

- **WHEN** an added URL is submitted again with a different fragment
- **THEN** the manager skips it by default
- **AND** submitting a URL with a distinct query remains eligible to create a task

#### Scenario: A completed task is removed or cleared from the panel

- **WHEN** a completed task is removed manually, cleared from the panel, had its file deleted, or was removed by startup cleanup
- **AND** its blocking persistent history record remains
- **THEN** the URL remains blocked by default
- **AND** any file preserved by task removal stays in the destination

#### Scenario: Clearing a task does not clear its history

- **WHEN** a task is removed manually, cleared from the panel, or removed by startup cleanup
- **THEN** its persistent history record remains

#### Scenario: A blocking history record is deleted or history is cleared

- **WHEN** no blocking task remains and the matching blocking history record is deleted or download history is cleared
- **THEN** the URL is eligible to be added again

### Requirement: Report skipped URLs once per submission

The manager SHALL provide a duplicate result to each submission path and send one Firefox skip notification for a submission that skips any URLs. The notification SHALL show the total skipped count, group entries by their specific reasons, and tell the user how to review and proceed. It SHALL NOT include URL text. Other entries in the submission SHALL remain eligible to be added.

#### Scenario: Mixed batch

- **WHEN** a batch contains new and repeated URLs, including an entry that matches both a paused task and a downloaded history record
- **THEN** the manager creates one task for each distinct eligible URL
- **AND** the notification counts each skip once in the total and once under each applicable reason

#### Scenario: A direct context-menu action is skipped

- **WHEN** a direct context-menu action or a monitor pre-check skips a URL
- **THEN** Firefox receives one skip notification naming the reasons and telling the user how to review the URL in a download dialog
- **AND** no dialog opens automatically

### Requirement: Recover from task creation failures

When task creation fails, the manager SHALL leave a way to complete the download.

#### Scenario: Direct monitoring cannot create a task

- **WHEN** task creation fails for an intercepted download in direct mode
- **THEN** the original Firefox request continues

#### Scenario: An add dialog submission contains failures

- **WHEN** task creation fails for any entries in an add dialog submission
- **THEN** the dialog stays open, shows which entries failed, and offers to retry only those entries with their original submitted URLs, options, and batch positions; a duplicate-matching key MUST NOT replace a request URL

### Requirement: Keep skipped Firefox imports intact

The manager SHALL apply Firefox import cleanup only to items accepted as new tasks.

#### Scenario: A browser download is already tracked

- **WHEN** a manual conversion or an automatic import encounters a duplicate URL
- **THEN** the source Firefox download continues in its existing state and its history entry is retained

### Requirement: Preserve the original incoming URL in both queue and history DB
Whether normalization is enabled or disabled, admission, monitoring, and task editing SHALL NOT rewrite the incoming URL. Queued tasks SHALL persist it in `TaskData.submittedUrl`, initialize `TaskData.url` to it for downloads, retries, and pause/resume before a redirect, and history DB rows SHALL persist it in `DownloadHistoryEntry.url` and derive the raw `urlKey` separately. A real HTTP redirect MAY update the effective transfer URL in `TaskData.url`; subsequent requests to that destination SHALL use the unnormalized effective URL, while `submittedUrl` preserves the original. An explicit URL edit may replace the submitted URL. Duplicate-matching keys, including normalized keys for submitted and final URLs, MUST NOT be used as download or retry targets.

#### Scenario: Download and pause/resume use the original incoming URL when normalization is enabled
- **GIVEN** normalization is enabled
- **WHEN** `https://a.com/dl?click=1?click=1` is admitted for download
- **THEN** the queued task stores `submittedUrl` as `https://a.com/dl?click=1?click=1` and initializes `url` to `https://a.com/dl?click=1?click=1`
- **AND** the download request (and retry or pause/resume before any redirect) uses `https://a.com/dl?click=1?click=1`
- **AND** its history DB record stores `url` as `https://a.com/dl?click=1?click=1` and `urlKey` as the raw key for `https://a.com/dl?click=1?click=1`
- **AND** its history DB record stores `normalizedUrlKey` as the normalized key for `https://a.com/dl?click=1`

#### Scenario: Download and pause/resume use the original incoming URL when normalization is disabled
- **GIVEN** normalization is disabled
- **WHEN** `https://a.com/dl?click=1?click=1` is admitted for download
- **THEN** the queued task stores `submittedUrl` as `https://a.com/dl?click=1?click=1` and initializes `url` to `https://a.com/dl?click=1?click=1`
- **AND** the download request (and retry or pause/resume before any redirect) uses `https://a.com/dl?click=1?click=1`
- **AND** its history DB record stores `url` as `https://a.com/dl?click=1?click=1` and `urlKey` as the raw key for `https://a.com/dl?click=1?click=1`

#### Scenario: A retry follows an actual HTTP redirect
- **GIVEN** a task was submitted with `https://a.com/dl?click=1?click=1` and actually redirected to `https://cdn.a.com/f?token=x?token=x`
- **WHEN** the task retries or resumes a network request to the effective destination
- **THEN** the request uses the unnormalized effective URL, including both token suffixes
- **AND** the originally submitted URL remains stored separately
- **AND** normalization, if enabled, affects only the keys compared for duplicate admission

### Requirement: Compare normalized URL keys on both sides when normalization is enabled
While repeated-query normalization is enabled, duplicate admission SHALL compare the normalized incoming URL with the normalized keys of retained tasks and persistent history (submitted and final URLs) by exact equality. This SHALL include records saved before this behavior existed, while normalization was disabled, or through history import. Incoming and stored task and history URLs SHALL NOT be rewritten.

#### Scenario: Single-suffix URL is blocked by a compounded history record
- **GIVEN** normalization is enabled
- **AND** history has a blocking record for `https://a.com/dl?click=1?click=1`
- **WHEN** `https://a.com/dl?click=1` is submitted from any entry point
- **THEN** it is a duplicate and no task or history row is created

#### Scenario: Compounded URL is blocked by a single-suffix history record
- **GIVEN** normalization is enabled
- **AND** history has a blocking record for `https://a.com/dl?click=1`
- **WHEN** `https://a.com/dl?click=1?click=1?click=1` is submitted
- **THEN** it is a duplicate

#### Scenario: Two differently compounded variants match
- **GIVEN** normalization is enabled
- **AND** history has a blocking record for `https://a.com/dl?click=1?click=1`
- **WHEN** `https://a.com/dl?click=1?click=1?click=1` is submitted
- **THEN** it is a duplicate

#### Scenario: Compounded restored task blocks a single-suffix URL
- **GIVEN** normalization is enabled
- **AND** a task restored at startup is queued, downloading, saving, or paused with URL `https://a.com/dl?click=1?click=1`
- **WHEN** `https://a.com/dl?click=1` is submitted
- **THEN** it is a duplicate
- **AND** the restored task keeps its stored URL

#### Scenario: Compounded final URL matches
- **GIVEN** normalization is enabled
- **AND** a blocking history record has final URL `https://cdn.a.com/f?token=x?token=x`
- **WHEN** `https://cdn.a.com/f?token=x` is submitted
- **THEN** it is a duplicate

#### Scenario: Pre-upgrade records match after upgrade
- **GIVEN** history rows were written by a version without normalized keys
- **WHEN** the new version starts with normalization enabled
- **THEN** repeated-query variants of those rows are duplicates without clearing or re-importing history

#### Scenario: Imported compounded record matches
- **GIVEN** normalization is enabled
- **AND** a CSV row `https://a.com/dl?click=1?click=1` with status `downloaded` was imported
- **WHEN** `https://a.com/dl?click=1` is submitted
- **THEN** it is a duplicate

#### Scenario: Records written while disabled match after enabling
- **GIVEN** normalization was disabled when `https://a.com/dl?click=1?click=1` was downloaded
- **WHEN** normalization is enabled and `https://a.com/dl?click=1` is submitted
- **THEN** it is a duplicate

#### Scenario: Failed-only compounded history does not block
- **GIVEN** normalization is enabled
- **AND** the only history record for `https://a.com/dl?click=1?click=1` is `failed`
- **WHEN** `https://a.com/dl?click=1` is submitted
- **THEN** it is admitted

#### Scenario: Matching normalization is silent
- **GIVEN** normalization is enabled
- **WHEN** duplicate matching normalizes the key of a stored task or history record
- **THEN** no repeated-query warning is logged for that record

#### Scenario: Non-identical, non-trailing, or ampersand repeats stay distinct
- **GIVEN** normalization is enabled
- **WHEN** `https://a.com/dl?click=1?x=2?click=1`, `https://a.com/dl?click=1?click=2`, or `https://a.com/dl?tag=a&tag=a` is compared with `https://a.com/dl?click=1` or `https://a.com/dl?tag=a`
- **THEN** they are not duplicates

### Requirement: Compare raw URL keys on both sides when normalization is disabled
While repeated-query normalization is disabled, duplicate admission SHALL NOT normalize repeated query suffixes in either the incoming URL or stored task and history keys.

#### Scenario: Compounded history does not block single-suffix URL
- **GIVEN** normalization is disabled
- **AND** history has a blocking record for `https://a.com/dl?click=1?click=1`
- **WHEN** `https://a.com/dl?click=1` is submitted
- **THEN** it is not a duplicate of that record

#### Scenario: Single-suffix history does not block compounded URL
- **GIVEN** normalization is disabled
- **AND** history has a blocking record for `https://a.com/dl?click=1`
- **WHEN** `https://a.com/dl?click=1?click=1` is submitted
- **THEN** it is not a duplicate of that record

#### Scenario: Identical raw URLs still match
- **GIVEN** normalization is disabled
- **AND** a retained active task or blocking history record has `https://a.com/dl?click=1?click=1`
- **WHEN** the same URL is submitted
- **THEN** it is a duplicate

#### Scenario: Records written while enabled are matched raw after disabling
- **GIVEN** normalization was enabled when `https://a.com/dl?click=1?click=1` was downloaded and stored with its original URL `https://a.com/dl?click=1?click=1`
- **WHEN** normalization is disabled and `https://a.com/dl?click=1` is submitted
- **THEN** it is not a duplicate of that record
- **AND** when `https://a.com/dl?click=1?click=1` is submitted while normalization is disabled, it is a duplicate of that record

### Requirement: Allow explicit per-submission history override with notification

The manager SHALL provide explicit, non-persistent history override controls (never a global disable setting): an unchecked-by-default "Ignore download history" checkbox in Add, Create, and Monitor dialogs, and `Option+Shift+Click` on webpage links when click-to-download is enabled. Dialogs and webpage context menus SHALL NOT bind hidden modifier-key overrides. When an override admits URL(s) present in `downloaded` history, the manager SHALL issue a clear override notification without URL text.

#### Scenario: Dialog submission overrides download history

- **WHEN** the user checks "Ignore download history" in the Add, Create, or Monitor dialog and submits a URL that has a `downloaded` record in history (and no active, queued, saving, or paused task)
- **THEN** the manager creates a new download task for that URL
- **AND** issues one Firefox notification stating that the URL was in download history and an override download was started

#### Scenario: Dialog override checkbox does not persist across openings

- **WHEN** the user checks "Ignore download history", submits a dialog, and later opens the dialog again
- **THEN** the "Ignore download history" checkbox is unchecked by default

#### Scenario: Webpage Option+Shift+Click overrides history in plain-click mode

- **WHEN** `plainClickDownload` is enabled and the user `Option+Shift+Click`s a link whose URL is `downloaded` in history
- **THEN** the manager creates a new direct download task ignoring history
- **AND** displays a clear override notification and in-page override confirmation toast

#### Scenario: Webpage Option+Shift+Click pre-arms dialog in option-click-only mode

- **WHEN** `optionClickDownload` is enabled, `plainClickDownload` is disabled, and the user `Option+Shift+Click`s a link
- **THEN** the manager opens the options dialog for that link with "Ignore download history" pre-checked

#### Scenario: Override submission matches no history entry

- **WHEN** the user submits a brand-new URL with history override enabled
- **THEN** the manager creates the task normally without issuing a history-override notification

#### Scenario: Override submission matches an active task

- **WHEN** the user submits a URL with history override enabled while an active, queued, saving, or paused task for that URL is already in the manager
- **THEN** the submission returns a duplicate result without creating another task
- **AND** no history-override notification is issued

### Requirement: Repeated-query normalization can be turned off in General options
Users SHALL be able to enable or disable repeated-query normalization in General options. The setting SHALL control only duplicate matching. It SHALL NOT change the incoming or effective URL used for downloads, retries, or resume, or the URL stored on tasks and history rows.

#### Scenario: Disabling normalization in General options
- **WHEN** the user disables repeated-query normalization in General options
- **THEN** duplicate matching compares raw keys on both sides
- **AND** the download and stored URLs remain the incoming URL

#### Scenario: Enabling normalization in General options
- **WHEN** the user enables repeated-query normalization in General options
- **THEN** repeated-query variants match as duplicates in both directions
- **AND** the download and stored URLs remain the incoming URL

### Requirement: Duplicate results list the exact reasons

A duplicate result SHALL list every distinct blocker found: each matching retained task state, any pending submission, each matching blocking history status, and any retained completion not confirmed in history. It SHALL NOT list bypassed checks as blockers or describe an unfinished record or pending submission as a completed download.

#### Scenario: Several blockers match one URL

- **WHEN** an ordinary submission matches a paused task, a saving task, and a downloaded history record
- **THEN** the result identifies the paused task, the saving task, and the previous download as distinct reasons

#### Scenario: An earlier entry is still being checked

- **WHEN** another entry in the same batch has reserved a matching URL
- **THEN** the result identifies the pending submission, even if the earlier entry later does not create a task

#### Scenario: History cannot be read

- **WHEN** a URL matches a retained blocking task but history lookup fails
- **THEN** the result still identifies the retained task state
- **AND** it does not claim a history match without evidence

#### Scenario: A retained completion is unconfirmed

- **WHEN** a retained completed download blocks the URL and a matching completed history record is unavailable
- **THEN** the result identifies the retained completion

### Requirement: Users can proceed with a skipped entry

An Add, Create, or opened Monitor dialog SHALL stay open after a duplicate skip and list each skipped entry with its reasons and one **Download anyway** action. The action SHALL bypass only duplicate checks for that entry on that attempt. It SHALL preserve the original submitted URL, options, start mode, and batch position and SHALL NOT affect earlier tasks or reservations or apply to other entries.

#### Scenario: Every submitted entry is skipped

- **WHEN** every entry submitted from a download dialog matches only a retained task or pending submission
- **THEN** the dialog stays open and each entry shows its reasons and a **Download anyway** action

#### Scenario: Download anyway proceeds despite multiple blockers

- **WHEN** the user chooses **Download anyway** for an entry matching a paused task and download history
- **THEN** the manager resubmits only that entry with its original submitted URL, options, and batch position
- **AND** it leaves the existing paused task and other listed entries alone

#### Scenario: Download anyway proceeds during a pending submission

- **WHEN** the user chooses **Download anyway** for an entry whose URL is still reserved by another submission
- **THEN** the manager may create a new task without releasing or replacing that reservation
- **AND** an ordinary request for the same URL is skipped as a pending submission until that new creation finishes

#### Scenario: Nothing remains to review

- **WHEN** no failed or skipped entry remains after submission
- **THEN** the dialog closes

### Requirement: Users can proceed with a duplicate URL edit

When a URL edit is refused because of a duplicate, the edit dialog SHALL keep the pending edits visible, show all duplicate reasons, and offer **Apply anyway** for that edit. The explicit action bypasses only duplicate checks. A refusal unrelated to duplicate detection SHALL NOT be presented as a duplicate.

#### Scenario: A URL edit matches a retained task and history

- **WHEN** a user attempts an edit to a URL that matches another task and a history record
- **THEN** both reasons are displayed and the edit is not applied until the user explicitly proceeds
- **AND** applying the edit does not change the other task
