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
