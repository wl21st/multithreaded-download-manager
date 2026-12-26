# download-url-admission Specification

## Purpose

Prevent repeat submissions from creating extra tasks for URLs that are already tracked by the download manager.

## Requirements

### Requirement: Skip URLs already in the manager

The manager SHALL reject a URL matching a retained task in `queued`, `downloading`, `saving`, or `paused` state, or a persistent history record in `downloaded`, `queued`, `downloading`, or `paused` status. URLs matching only failed tasks or failed history records SHALL remain eligible. URL matching SHALL ignore fragments and preserve query order. Redirected tasks SHALL retain submitted and final URLs for matching.

#### Scenario: An existing task has the URL

- **WHEN** a submitted URL matches a paused, queued, downloading, or saving task
- **THEN** the submission returns a duplicate result without creating a task or starting a transfer for it
- **AND** the existing task keeps its state and settings

#### Scenario: A failed-only URL is submitted again

- **WHEN** a submitted URL matches only retained failed task(s) and failed history record(s)
- **THEN** the manager admits a new task and leaves the failed task row(s) intact

#### Scenario: A URL is blocked by persistent history

- **WHEN** a submitted URL matches a `downloaded`, `queued`, `downloading`, or `paused` history record and no matching active task exists
- **THEN** the submission returns a duplicate result without creating a task

#### Scenario: History override bypasses a persistent record

- **WHEN** a submission specifies history override for a URL matching a blocking history record and no matching active, queued, saving, or paused task exists
- **THEN** the manager admits a new task and issues one clear history-override notification without URL text

#### Scenario: History override does not bypass a retained task

- **WHEN** a submission specifies history override for a URL matching an active, queued, saving, or paused task
- **THEN** the submission returns a duplicate result without creating another task

#### Scenario: A monitored form redirects to a GET download

- **WHEN** a monitored form submission redirects to a GET download URL
- **THEN** the manager uses the final download URL for matching and retains the submitted URL for future matching

#### Scenario: The same URL is submitted concurrently

- **WHEN** two requests submit the same new URL before its first task finishes initializing
- **THEN** at most one request creates a task

#### Scenario: A redirected task is restored

- **WHEN** a task previously followed a redirect and completed (whether still retained or cleared) and the user submits its original URL after restarting Firefox
- **THEN** the manager skips the original URL unless history override is specified

#### Scenario: A form produces distinct downloads

- **WHEN** two monitored form submissions to the same URL redirect to different GET download URLs
- **THEN** the manager admits both downloads if neither final URL is already retained or `downloaded` in history

#### Scenario: URLs differ only by fragment or have different queries

- **WHEN** an added URL is submitted again with a different fragment
- **THEN** the manager skips it
- **AND** submitting a URL with a distinct query remains eligible to create a task

#### Scenario: A completed task is removed or cleared from the panel

- **WHEN** a completed task is removed manually, cleared from the panel, had its file deleted, or was removed by startup cleanup
- **AND** its blocking persistent history record remains
- **THEN** the URL remains blocked unless the submission specifies history override
- **AND** any file preserved by task removal stays in the destination

#### Scenario: Clearing a task does not clear its history

- **WHEN** a task is removed manually, cleared from the panel, or removed by startup cleanup
- **THEN** its persistent history record remains

#### Scenario: A blocking history record is deleted or history is cleared

- **WHEN** no blocking task remains and the matching blocking history record is deleted or download history is cleared
- **THEN** the URL is eligible to be added again

### Requirement: Report skipped URLs once per submission

The manager SHALL provide a duplicate result to each submission path and issue one Firefox notification per submission that skipped any URLs. The notification SHALL state the skipped count without including URL text. Other entries in the submission SHALL remain eligible to be added.

#### Scenario: Mixed batch

- **WHEN** a batch contains new URLs and repeated URLs, including repeated entries within the batch
- **THEN** the manager creates one task for each distinct eligible URL
- **AND** it sends one notification with the number of entries skipped

#### Scenario: A direct context-menu action is skipped

- **WHEN** the user chooses a direct download or add-paused action for a URL already in the manager
- **THEN** Firefox receives one duplicate notification without opening a dialog

### Requirement: Recover from task creation failures

When task creation fails, the manager SHALL leave a way to complete the download.

#### Scenario: Direct monitoring cannot create a task

- **WHEN** task creation fails for an intercepted download in direct mode
- **THEN** the original Firefox request continues

#### Scenario: An add dialog submission contains failures

- **WHEN** task creation fails for any entries in an add dialog submission
- **THEN** the dialog stays open, shows which entries failed, and offers to retry only those entries with their original options and batch positions

### Requirement: Keep skipped Firefox imports intact

The manager SHALL apply Firefox import cleanup only to items accepted as new tasks.

#### Scenario: A browser download is already tracked

- **WHEN** a manual conversion or an automatic import encounters a duplicate URL
- **THEN** the source Firefox download continues in its existing state and its history entry is retained

### Requirement: Preserve the original incoming URL in both queue and history DB
Whether normalization is enabled or disabled, admission, monitoring, and task editing SHALL NOT rewrite the incoming URL. Queued tasks SHALL persist it in `TaskData.submittedUrl`, initialize `TaskData.url` to it for downloads (and pause/resume before redirect), and history DB rows SHALL persist it in `DownloadHistoryEntry.url` and raw `urlKey`.

#### Scenario: Download and pause/resume use the original incoming URL when normalization is enabled
- **GIVEN** normalization is enabled
- **WHEN** `https://a.com/dl?click=1?click=1` is admitted for download
- **THEN** the queued task stores `submittedUrl` as `https://a.com/dl?click=1?click=1` and initializes `url` to `https://a.com/dl?click=1?click=1`
- **AND** the download request (and pause/resume before any redirect) uses `https://a.com/dl?click=1?click=1`
- **AND** its history DB record stores `url` as `https://a.com/dl?click=1?click=1` and `urlKey` as the raw key for `https://a.com/dl?click=1?click=1`
- **AND** its history DB record stores `normalizedUrlKey` as the normalized key for `https://a.com/dl?click=1`

#### Scenario: Download and pause/resume use the original incoming URL when normalization is disabled
- **GIVEN** normalization is disabled
- **WHEN** `https://a.com/dl?click=1?click=1` is admitted for download
- **THEN** the queued task stores `submittedUrl` as `https://a.com/dl?click=1?click=1` and initializes `url` to `https://a.com/dl?click=1?click=1`
- **AND** the download request (and pause/resume before any redirect) uses `https://a.com/dl?click=1?click=1`
- **AND** its history DB record stores `url` as `https://a.com/dl?click=1?click=1` and `urlKey` as the raw key for `https://a.com/dl?click=1?click=1`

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

### Requirement: Sanitize invalid repeated-question-mark query suffixes before admission
By default the manager SHALL collapse consecutive identical trailing `?`-delimited query segments before duplicate matching, task creation, or history persistence, and log a credential-safe warning. Users SHALL be able to disable normalization in General options independently of link restoration.

#### Scenario: Already-compounded repeated query suffix is sanitized before task creation and history
- **WHEN** any submission path (plain click, download monitor, context menu, add dialog, or task edit) submits an HTTP(S) URL with repeated `?`-delimited trailing query segments such as `https://example.com/dl/1?click=1?click=1?click=1` or `https://example.com/dl/1?submit=1?submit=1`
- **THEN** the manager collapses the URL to `https://example.com/dl/1?click=1` or `https://example.com/dl/1?submit=1` before admission, download, and history storage
- **AND** logs a warning without exposing URL userinfo or credentials

#### Scenario: Compounded suffix after an existing query collapses only the repeated suffix
- **WHEN** a submitted URL contains an existing query followed by repeated `?`-delimited trailing segments such as `https://example.com/dl/1?id=42?submit=1?submit=1`
- **THEN** the manager collapses only the repeated trailing segment to `https://example.com/dl/1?id=42?submit=1`
- **AND** logs a credential-safe warning

#### Scenario: Compounded URL matches an existing single-suffix task or history record as duplicate
- **GIVEN** `https://example.com/dl/1?submit=1` is already tracked in an active task or blocking persistent history record
- **WHEN** `https://example.com/dl/1?submit=1?submit=1` is submitted from any entry point on any platform
- **THEN** the manager sanitizes it to `https://example.com/dl/1?submit=1`, detects it as a duplicate, and creates no new task or history row

#### Scenario: Valid URLs with distinct nested question marks or standard ampersand parameters are untouched
- **WHEN** a submitted URL has a distinct nested `?` inside a query value (such as `https://proxy.example/dl?next=https://cdn.example/f?a=1`) or standard `&`-separated query parameters (such as `https://example.com/dl/1?tag=a&tag=a`)
- **THEN** the manager preserves the URL unchanged and logs no sanitization warning

#### Scenario: Disabled normalization preserves repeated query segments
- **GIVEN** repeated-query normalization is disabled
- **WHEN** a download or URL edit submits `https://example.com/download?key=part?key=part`
- **THEN** the original query is used for duplicate matching, downloading, and persistence without a normalization warning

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
