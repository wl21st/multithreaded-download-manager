# webpage-download-menu Specification

## Purpose

Let users start, configure, or collect downloads from a compact webpage context menu, with explicit paused creation and access to the download manager.

## Requirements

### Requirement: Compact webpage submenu
The system SHALL replace the existing webpage download entry with one localized "Download Manager" submenu. Its children SHALL be "Download now", "Add paused", "Download options...", a separator, and "Open manager", in that order. It SHALL retain link and selection contexts on HTTP(S) webpages and MUST NOT add an entry for an otherwise empty page context.

#### Scenario: Right-click a supported link
- **WHEN** the user right-clicks an HTTP(S) link on an HTTP(S) webpage with the extension menu enabled
- **THEN** one "Download Manager" entry exposes the ordered submenu actions
- **AND** the old "Download with Multithreaded Download Manager" entry is absent

#### Scenario: Right-click selected page content
- **WHEN** the user right-clicks selected content on an HTTP(S) webpage with the extension menu enabled
- **THEN** the submenu is available for the existing selected-links workflow

#### Scenario: Right-click empty page space
- **WHEN** the user right-clicks page space with no link or selection context
- **THEN** this feature does not add the download submenu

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
When a selection context is present, each download action SHALL open the existing selected-links picker for the invoking tab, preserving existing link discovery and selection rules. No task SHALL be created before submission. "Add paused" SHALL make the picker's primary submission, including Enter, create paused tasks; the other actions SHALL use normal download submission. Changing focus MUST NOT silently substitute another tab.

#### Scenario: Add selected links as paused
- **WHEN** the user chooses "Add paused" on a selection and submits the picked links with the primary button or Enter
- **THEN** only the picked links become paused tasks
- **AND** no download request is issued for those tasks

#### Scenario: Review selected downloads
- **WHEN** the user chooses "Download now" or "Download options..." on a selection
- **THEN** the picker opens for review and creates no tasks before submission
- **AND** its normal submission starts or queues only the picked links

#### Scenario: Invocation tab loses focus
- **WHEN** focus changes before the picker loads its links
- **THEN** the picker retains the invoking tab as its source
- **AND** an unavailable source reports the existing inaccessible-or-closed-page error rather than loading another tab

#### Scenario: Empty selection result or cancellation
- **WHEN** discovery finds no eligible links, no links are picked, or the picker is cancelled
- **THEN** no task is created without a valid submission
- **AND** arbitrary selected text is not newly interpreted as a list of download URLs

### Requirement: Menu settings compatibility
The existing context-menu visibility toggle SHALL control the whole webpage submenu, including changes made while the extension is running. The submenu's "Add paused" and a picker explicitly opened in paused mode MUST remain usable when the ordinary dialog's "Show add paused" setting is off. Explicit submenu actions SHALL take precedence over the legacy action preference, and Options SHALL explain that behavior.

#### Scenario: Disable and re-enable the menu
- **WHEN** the user disables and then re-enables the existing link-context-menu setting
- **THEN** the whole submenu disappears and returns once, with no orphaned or duplicate entries

#### Scenario: Ordinary dialog paused button is hidden
- **GIVEN** "Show add paused" is disabled
- **WHEN** the user invokes the submenu's "Add paused" for a link or selection
- **THEN** paused creation remains available and retains its paused behavior
- **AND** unrelated creation dialogs retain their existing button visibility behavior

### Requirement: Manager access without task creation
"Open manager" SHALL open or activate the existing manager in a tab without creating or starting a download task. It SHALL work for both supported link and selection contexts.

#### Scenario: Manager already open
- **WHEN** the user chooses "Open manager" with an existing manager tab available
- **THEN** that tab is activated using existing manager behavior and no task is created

#### Scenario: Manager is closed
- **WHEN** the user chooses "Open manager" without an existing manager tab
- **THEN** a manager tab opens and no task is created

### Requirement: Unsupported clicked targets
Without a selection context, the download actions MUST NOT create a task or issue a download request for a non-HTTP(S) link. The unsupported target MUST NOT be silently converted into a download of the page or another tab's content.

#### Scenario: Unsupported link protocol
- **WHEN** a download action is invoked for a mail, script, or other non-HTTP(S) link without a selection
- **THEN** no download task or request is created from that target
