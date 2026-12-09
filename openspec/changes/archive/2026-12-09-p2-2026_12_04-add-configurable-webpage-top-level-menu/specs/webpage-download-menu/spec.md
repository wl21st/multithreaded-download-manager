# Spec Delta

## Purpose

Let users configure whether the webpage context menu appears as a single 1-click top-level item (defaulting to direct download) or as a multi-action submenu, while preserving explicit immediate download, immediate paused creation, options review, selected-links handoff, and manager access.

## ADDED Requirements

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
- **GIVEN** the webpage menu mode is `submenu`
- **WHEN** the user chooses `"Open manager"` on a link or selection
- **THEN** the existing manager tab is activated (or a new manager tab opens if closed) and no download task is created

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

#### Scenario: Invocation tab becomes unavailable
- **WHEN** focus changes or the invoking tab closes before the picker loads links
- **THEN** the picker retains the invoking tab ID and reports the existing inaccessible-or-closed-page error instead of loading another tab

### Requirement: Menu visibility and dialog setting independence
The existing context-menu visibility toggle SHALL show or hide whichever webpage menu structure is active (`top-level` or `submenu`) without leaving duplicate entries. Both top-level `addPaused` and submenu `"Add paused"` (including paused selection pickers) MUST remain usable when the ordinary dialog's `"Show add paused"` setting is disabled. Options SHALL present both the visibility toggle and the four-mode selector cleanly.

#### Scenario: Disable and re-enable the menu in any mode
- **WHEN** the user disables and re-enables the webpage context-menu visibility toggle
- **THEN** the active top-level entry or submenu disappears and returns once with no orphaned or duplicate entries

#### Scenario: Ordinary dialog paused button is hidden
- **GIVEN** `"Show add paused"` is disabled
- **WHEN** the user creates a task or submits a selection picker via `addPaused` top-level mode or submenu `"Add paused"`
- **THEN** paused creation remains available while unrelated creation dialogs retain their existing button visibility

### Requirement: Unsupported clicked targets
Without a selection context, the top-level entry and submenu download actions MUST NOT create a task or issue a download request for a non-HTTP(S) link, and SHOULD appear disabled when shown for an unsupported link target.

#### Scenario: Unsupported link protocol
- **WHEN** a webpage menu download entry is shown or invoked for a `mailto:`, `javascript:`, or other non-HTTP(S) link without a selection
- **THEN** download action entries are disabled on display and no download task or request is created on click
