# webpage-download-menu Specification

## Purpose

Let users start, configure, or collect downloads from a compact webpage context menu, with explicit paused creation and access to the download manager.

## Requirements

### Requirement: Configurable webpage menu mode with top-level default
The system SHALL support four webpage context-menu modes (`downloadDirectly`, `addPaused`, `askForOptions`, and `submenu`), defaulting to `downloadDirectly`. Top-level modes SHALL register a single top-level entry on HTTP(S) link and selection contexts; `submenu` mode SHALL register one `"Download Manager"` submenu instead, never keeping multiple top-level webpage items active simultaneously.

#### Scenario: Default installation uses top-level direct download
- **GIVEN** default settings with the webpage context menu enabled
- **WHEN** the user right-clicks an HTTP(S) link or selected content on an HTTP(S) webpage
- **THEN** a single top-level entry for direct download is shown without opening a submenu

#### Scenario: Switch between top-level and submenu modes at runtime
- **WHEN** the user changes the webpage menu mode between any top-level mode and `submenu` in Options
- **THEN** the webpage context menu switches to reflect only the selected mode without leaving duplicate or orphaned entries

#### Scenario: Right-click empty page space
- **WHEN** the user right-clicks page space with no link or selection context in any mode
- **THEN** this feature does not add a webpage download entry or submenu

### Requirement: Concise MDM prefix for top-level entry
In any top-level mode (`downloadDirectly`, `addPaused`, or `askForOptions`), the single top-level webpage menu entry SHALL use a concise `"MDM: "` prefix combined with the configured action label rather than the full extension name.

#### Scenario: Top-level labels per configured mode
- **WHEN** the webpage menu mode is set to `downloadDirectly`, `addPaused`, or `askForOptions`
- **THEN** the top-level menu label displays `"MDM: "` followed by the localized action label (for example, `"MDM: Download now"`, `"MDM: Add paused"`, or `"MDM: Download options..."`)

### Requirement: Top-level mode link actions
For a valid HTTP(S) link without a selection context, clicking the single top-level entry SHALL immediately start or queue a task (`downloadDirectly`), create and persist a paused task without issuing requests (`addPaused`), or open the prefilled creation-options dialog (`askForOptions`).

#### Scenario: Top-level direct download obeys scheduler limits
- **WHEN** the mode is `downloadDirectly` and the user clicks the top-level entry on a valid link while the simultaneous-task limit is exhausted
- **THEN** the new task queues under the scheduler rather than bypassing the limit

#### Scenario: Top-level add paused creates a paused task with zero requests
- **WHEN** the mode is `addPaused` and the user clicks the top-level entry on a valid link
- **THEN** one paused task appears with the link and referring page
- **AND** no download request is issued for that task until explicitly started, even across scheduler capacity freeing or browser restart

#### Scenario: Top-level ask for options allows cancellation
- **WHEN** the mode is `askForOptions` and the user clicks the top-level entry on a valid link and then cancels the dialog
- **THEN** no task is created by that invocation

### Requirement: Multi-action webpage submenu
When configured in `submenu` mode, the system SHALL display one localized `"Download Manager"` parent entry whose children are `"Download now"`, `"Add paused"`, `"Download options..."`, a separator, and `"Open manager"`, in that order.

#### Scenario: Submenu exposes all explicit actions
- **GIVEN** the webpage menu mode is set to `submenu` and the webpage menu is enabled
- **WHEN** the user right-clicks an HTTP(S) link on an HTTP(S) webpage
- **THEN** `"Download Manager"` exposes `"Download now"`, `"Add paused"`, `"Download options..."`, a separator, and `"Open manager"` in that order

#### Scenario: Open manager activates or opens manager without task creation
- **GIVEN** the webpage menu mode is set to `submenu`
- **WHEN** the user chooses `"Open manager"` on a link or selection
- **THEN** the existing manager tab is activated (or a new manager tab opens if closed) and no download task is created

### Requirement: Explicit immediate download
For a valid clicked HTTP(S) link without a selection context, "Download now" SHALL create one task using that link, its referring page, and current task defaults, and request its start through normal scheduling. The action MUST NOT be redirected to the options dialog by the legacy direct-versus-options preference.

#### Scenario: Legacy preference asks for options
- **GIVEN** the existing context-menu preference is set to ask for options
- **WHEN** the user chooses "Download now" for a valid link
- **THEN** the task starts or queues under existing scheduling limits without opening the options dialog

#### Scenario: Scheduler is full
- **WHEN** the user chooses "Download now" while the simultaneous-task limit is exhausted
- **THEN** the new task queues under the existing scheduler rather than bypassing the limit

### Requirement: Immediate paused creation
For a valid clicked HTTP(S) link without a selection context, "Add paused" SHALL create and persist one task in the existing paused state without opening a creation dialog or issuing download requests for that task. It MUST NOT start automatically when scheduler capacity becomes available or after browser restart. Explicit Start SHALL use normal scheduling.

#### Scenario: Collect a link without downloading
- **GIVEN** either value of the legacy direct-versus-options preference
- **WHEN** the user chooses "Add paused" for a valid link
- **THEN** one paused task appears with the link and referring page
- **AND** no download request for that task is issued

#### Scenario: Idle scheduler and restart
- **GIVEN** a successfully persisted task created by "Add paused"
- **WHEN** scheduler capacity becomes available or the browser restarts
- **THEN** the task remains paused and issues no download requests until explicitly started

#### Scenario: Start a collected task
- **WHEN** the user chooses Start on a task created by "Add paused"
- **THEN** the task starts or queues according to existing limits

### Requirement: Explicit download options
For a valid clicked HTTP(S) link without a selection context, "Download options..." SHALL open the existing creation-options dialog prefilled with the clicked URL and referring page. It MUST NOT create a task or request a transfer before submission, regardless of the legacy direct-versus-options preference. Cancellation SHALL create no task.

#### Scenario: Legacy preference downloads directly
- **GIVEN** the existing context-menu preference is set to download directly
- **WHEN** the user chooses "Download options..." for a valid link
- **THEN** the prefilled options dialog opens and no task is created until submission

#### Scenario: Cancel options
- **WHEN** the user cancels the options dialog opened from the submenu
- **THEN** no task is created by that invocation

### Requirement: Selection action handoff
With a selection context, invoking the top-level entry or any submenu download action SHALL open the selected-links picker pinned to the invoking tab without creating tasks beforehand or substituting another tab on focus change. Paused mode or action SHALL make primary submission (including Enter) create paused tasks; other modes SHALL use normal submission.

#### Scenario: Selection in top-level addPaused mode
- **GIVEN** the webpage menu mode is `addPaused`
- **WHEN** the user clicks the top-level entry on selected page content and submits picked links with the primary button or Enter
- **THEN** only the picked links become paused tasks and no download request is issued for them

#### Scenario: Selection in top-level downloadDirectly or askForOptions mode
- **GIVEN** the webpage menu mode is `downloadDirectly` or `askForOptions`
- **WHEN** the user clicks the top-level entry on selected page content
- **THEN** the selected-links picker opens for review with normal download submission and creates no tasks until submitted

#### Scenario: Add selected links as paused
- **WHEN** the user chooses "Add paused" on a selection and submits the picked links with the primary button or Enter
- **THEN** only the picked links become paused tasks
- **AND** no download request is issued for those tasks

#### Scenario: Review selected downloads
- **WHEN** the user chooses "Download now" or "Download options..." on a selection
- **THEN** the picker opens for review and creates no tasks before submission
- **AND** its normal submission starts or queues only the picked links

#### Scenario: Invocation tab becomes unavailable
- **WHEN** focus changes or the invoking tab closes before the picker loads links
- **THEN** the picker retains the invoking tab ID and reports the existing inaccessible-or-closed-page error instead of loading another tab

#### Scenario: Empty selection result or cancellation
- **WHEN** discovery finds no eligible links, no links are picked, or the picker is cancelled
- **THEN** no task is created without a valid submission
- **AND** arbitrary selected text is not newly interpreted as a list of download URLs

### Requirement: Menu visibility and dialog setting independence
The existing context-menu visibility toggle SHALL show or hide whichever webpage menu structure is active (`top-level` or `submenu`) without leaving duplicate entries. Both top-level `addPaused` and submenu `"Add paused"` (including paused selection pickers) MUST remain usable when the ordinary dialog's `"Show add paused"` setting is disabled. Options SHALL present both the visibility toggle and the four-mode selector cleanly.

#### Scenario: Disable and re-enable the menu in any mode
- **WHEN** the user disables and re-enables the webpage context-menu visibility toggle
- **THEN** the active top-level entry or submenu disappears and returns once with no orphaned or duplicate entries

#### Scenario: Toggle visibility immediately after a mode change
- **WHEN** the user changes the webpage menu mode and then disables the context-menu visibility toggle
- **THEN** the active menu structure for the new mode disappears
- **AND** re-enabling the toggle shows it again with no orphaned or duplicate entries, including when the browser does not provide a menu removal API

#### Scenario: Ordinary dialog paused button is hidden
- **GIVEN** `"Show add paused"` is disabled
- **WHEN** the user creates a task or submits a selection picker via `addPaused` top-level mode or submenu `"Add paused"`
- **THEN** paused creation remains available while unrelated creation dialogs retain their existing button visibility

### Requirement: Manager access without task creation
"Open manager" SHALL open or activate the existing manager in a tab without creating or starting a download task. It SHALL work for both supported link and selection contexts.

#### Scenario: Manager already open
- **WHEN** the user chooses "Open manager" with an existing manager tab available
- **THEN** that tab is activated using existing manager behavior and no task is created

#### Scenario: Manager is closed
- **WHEN** the user chooses "Open manager" without an existing manager tab
- **THEN** a manager tab opens and no task is created

### Requirement: Unsupported clicked targets
Without a selection context, the top-level entry and submenu download actions MUST NOT create a task or issue a download request for a non-HTTP(S) link, and SHOULD appear disabled when shown for an unsupported link target.

#### Scenario: Unsupported link protocol
- **WHEN** a webpage menu download entry is shown or invoked for a `mailto:`, `javascript:`, or other non-HTTP(S) link without a selection
- **THEN** download action entries are disabled on display and no download task or request is created on click

### Requirement: Restore click-mutated link href after extension navigation cancellation
When the extension cancels browser navigation for a clicked webpage link—via a click-download shortcut or download monitoring on any platform—it SHALL submit the post-click URL, restore the anchor's `href` attribute to its pre-gesture value generically for any mutation, and log a credential-safe warning. It MUST NOT alter `href` when navigation is not cancelled by the extension or when a page handler cancels the click. Restoring the DOM attribute is separate from the admitted request: the captured post-click URL MUST remain unnormalized for downloading and retry, even if its comparison key is normalized for deduplication.

#### Scenario: Repeat plain left-click on a link whose click handler appends any query parameter
- **GIVEN** silent download on plain left-click is enabled and a webpage link's click handler appends a query suffix (such as `?click=1` or `?submit=1`) to its `href`
- **WHEN** the user plain-clicks the link a first time and then clicks the same link a second time
- **THEN** the first click submits the post-click URL with a single suffix, synchronously restores the link's `href` to its pre-click value, and logs a warning without URL credentials
- **AND** the second click submits the same single-suffix URL, is detected as a duplicate, and creates no additional task

#### Scenario: The captured post-click URL contains repeated query suffixes
- **WHEN** an intercepted link already has a compounded post-click URL and the submission is accepted or deliberately retried
- **THEN** the download or retry uses that captured URL without collapsing its query suffixes
- **AND** any repeated-query normalization is confined to duplicate-matching keys

#### Scenario: Rapid double-click before background admission finishes
- **GIVEN** silent download on plain left-click is enabled and a webpage link's click handler mutates `href` on click
- **WHEN** the user clicks the same link twice in rapid succession before the first submission resolves
- **THEN** the `href` attribute is already restored before the second click runs
- **AND** both clicks submit the same URL so duplicate admission admits at most one task

#### Scenario: Monitored download cancellation restores mutated href on macOS, Windows, and Linux
- **GIVEN** download monitoring is enabled on any supported OS and a webpage link's click or pointer handler mutates its `href` (such as appending `?submit=1`)
- **WHEN** the user clicks the link normally and download monitoring cancels the browser navigation (whether creating a task directly or skipping a duplicate)
- **THEN** the extension restores the clicked link's `href` to its pre-gesture value and logs a credential-safe warning
- **AND** clicking the same link again submits the same single-suffix URL instead of compounding `?submit=1?submit=1`

#### Scenario: Link href mutated during pointerdown or mousedown
- **GIVEN** click-download interception or download monitoring is enabled and a webpage handler mutates the link's `href` on `pointerdown` or `mousedown` before `click`
- **WHEN** the extension cancels navigation for that link click
- **THEN** the extension submits the post-click URL, restores `href` to the value captured before `pointerdown`/`mousedown`, and logs a credential-safe warning

#### Scenario: Option-click and Option+Shift+Click also restore click-mutated href
- **GIVEN** Option-click or plain-click download is enabled and a link mutates its `href` on click
- **WHEN** the user invokes Option-click (options dialog) or Option+Shift+Click (history override)
- **THEN** the action uses the post-click URL, restores the link's `href` to its pre-gesture value, and logs a credential-safe warning

#### Scenario: Page handler adds href during click on an anchor without href
- **GIVEN** click-download interception or download monitoring is enabled and an `<a>` or `<area>` element initially has no `href` attribute until a page handler sets one during the gesture
- **WHEN** the extension cancels navigation for that click
- **THEN** the extension submits the post-click URL, removes the `href` attribute to restore the pre-gesture DOM state, and logs a credential-safe warning

#### Scenario: Non-intercepted or page-cancelled click leaves href untouched
- **WHEN** a click is cancelled by a page handler, navigates normally without extension cancellation, targets a non-HTTP(S) or same-page fragment link, or uses a modifier whose shortcut is disabled
- **THEN** the extension does not modify or restore the link's `href` attribute and logs no restoration warning

#### Scenario: Legitimate page updates between clicks are preserved
- **GIVEN** a single-page application updates a link element's `href` between user clicks
- **WHEN** the user clicks that link after the update
- **THEN** restoration returns the `href` to the updated pre-gesture value rather than an earlier click's value

#### Scenario: Monitoring cancels overlapping clicks on one link
- **WHEN** two clicks mutate the same link before their monitored requests are cancelled
- **THEN** the manager undoes the cancelled mutations in reverse gesture order, regardless of the order in which cancellation messages arrive
- **AND** it leaves the current `href` alone if the page has since changed it independently

### Requirement: Optional macOS Option-click download
The extension SHALL offer off-by-default macOS Interface options for plain left-click silent download and Option-left-click options dialog on HTTP(S) links in eligible webpages. It SHALL handle trusted primary mouse clicks and respect a page handler that cancelled the click. The Option-click option SHALL explain that enabling it gives the shortcut precedence over Firefox’s optional Option-click Save Link action on eligible links.

#### Scenario: First use and disabling the shortcuts
- **WHEN** the options are off, including on an existing profile without the settings
- **THEN** the extension does not intercept plain left-click or Option-click
- **AND** disabling either option stops interception for that gesture in pages with an already loaded handler

#### Scenario: Enabling on macOS
- **WHEN** the user enables either option and opens or reloads an eligible webpage
- **THEN** a trusted plain left-click on a valid HTTP(S) link invokes Download now without following the link or opening the options popup when plain left-click is enabled
- **AND** a trusted Option-left-click on a valid HTTP(S) link opens the download options popup without following the link when Option-click is enabled

#### Scenario: Other gestures retain their behavior
- **WHEN** the user clicks with another modifier, an unsupported mouse button, or on a target without an eligible link, or a page cancels the click
- **THEN** the shortcut does not cancel the event or submit a download

### Requirement: Shortcut uses direct link admission and feedback

When enabled, plain left-click SHALL submit the clicked link directly with the source referrer and tab title and use the existing task defaults, duplicate detection, and scheduler. Option-click SHALL continue to open download options when enabled. On-page feedback for a direct submission SHALL distinguish admission, duplicate skip, and failure. For a duplicate skip it SHALL name every distinct reason reported by admission and tell the user how to review the link in a download dialog.

#### Scenario: Accepted download

- **WHEN** the user plain-clicks an eligible link with direct click downloading enabled and admission succeeds
- **THEN** the extension creates exactly one task, starts or queues it normally, and confirms it was added

#### Scenario: Link matches more than one blocker

- **WHEN** a direct link submission matches a saving task and a downloaded history record
- **THEN** on-page feedback identifies both the saving task state and the previous download
- **AND** it tells the user how to reach a download dialog to review the link and choose whether to proceed

#### Scenario: An unfinished record or reservation blocks the link

- **WHEN** a direct link submission is skipped because of an unfinished history record or a pending submission
- **THEN** on-page feedback names the actual reason without implying a completed download or a task already created

#### Scenario: Duplicate or failure

- **WHEN** a direct link submission is skipped as a duplicate or fails for another reason
- **THEN** on-page feedback distinguishes the skip from the failure and never reports that a task was added
