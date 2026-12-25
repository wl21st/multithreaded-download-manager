# download-panel-ui Specification

## Purpose

Defines interactive ergonomics and window presentation for the main downloads panel, including configurable confirmation bypasses for deleting files and removing unfinished entries, inline toolbar keyword filtering with persisted query history, and default standalone window behavior.

## Requirements

### Requirement: Configurable confirmation bypass for deleting downloaded files
The extension SHALL provide a boolean setting `skipConfirmDeleteFile` (defaulting to `false`) in Options under the Interface tab that controls whether the main downloads panel prompts for confirmation before deleting a completed download's file from disk.

#### Scenario: Default setting preserves delete-file confirmation
- **WHEN** `skipConfirmDeleteFile` is `false` and the user invokes "Delete file" (`action_deleteFile`) on a completed task
- **THEN** the panel SHALL prompt with `confirmDeleteFile` before invoking `backgroundRemote.deleteTaskFile`
- **AND** canceling the confirmation SHALL leave both the file on disk and the task entry intact

#### Scenario: Enabled setting skips delete-file confirmation
- **WHEN** `skipConfirmDeleteFile` is `true` and the user invokes "Delete file" (`action_deleteFile`) on a completed task
- **THEN** the panel SHALL invoke `backgroundRemote.deleteTaskFile` directly without displaying a confirmation dialog

#### Scenario: Missing file fallback respects entry-removal setting
- **WHEN** `action_deleteFile` runs on a completed task whose file returns `FILE_NOT_FOUND` (or on a non-completed task)
- **THEN** it SHALL fall back to `action_remove` using the entry-removal confirmation policy

### Requirement: Configurable confirmation bypass for removing download entries
The extension SHALL provide an independent boolean setting `skipConfirmRemoveTask` (defaulting to `false`) in Options under the Interface tab that controls whether the main downloads panel prompts for confirmation before removing unfinished download entries.

#### Scenario: Default setting prompts for unfinished single-task removal
- **WHEN** `skipConfirmRemoveTask` is `false` and the user triggers `action_remove` on a non-completed task (`downloading`, `saving`, `paused`, `failed`, or `queued`)
- **THEN** the panel SHALL prompt with `confirmRemove` before removing the task

#### Scenario: Enabled setting skips confirmation for single-task removal
- **WHEN** `skipConfirmRemoveTask` is `true` and the user triggers `action_remove` on any task
- **THEN** the panel SHALL remove the task entry directly without displaying a confirmation dialog

#### Scenario: Bulk remove selected and clear failed respect the remove-entry setting
- **WHEN** `skipConfirmRemoveTask` is `true` and the user clicks `#remove-selected` (with unfinished tasks selected) or `#clear-failed-tasks`
- **THEN** the panel SHALL remove the targeted tasks directly without displaying `confirmRemove`
- **AND** when `skipConfirmRemoveTask` is `false`, both `#remove-selected` (if any selected task is not `completed`) and `#clear-failed-tasks` SHALL continue to prompt with `confirmRemove`

#### Scenario: Unrelated confirmation prompts remain active
- **WHEN** `skipConfirmDeleteFile` and/or `skipConfirmRemoveTask` are enabled
- **THEN** unrelated confirmation prompts (`confirmPauseIsStop`, `confirmReset`, `confirmRestartLegacyDirect`, and Download History deletion prompts) SHALL remain unaffected

### Requirement: Live synchronization of confirmation settings in open panels
Open downloads panel views (standalone window, tab, sidebar, or popup) SHALL stay synchronized with changes to `skipConfirmDeleteFile` and `skipConfirmRemoveTask` without requiring the panel to be reopened.

#### Scenario: Toggling option updates already-open panel
- **WHEN** a user changes `skipConfirmDeleteFile` or `skipConfirmRemoveTask` in Options while a downloads panel window or tab is already open
- **THEN** the open panel SHALL update its in-memory confirmation flags from `browser.storage.onChanged` immediately for subsequent actions

### Requirement: Inline toolbar keyword filter in the downloads panel
The main downloads panel SHALL render a keyword filter input directly inside `#toolbar` that filters displayed download tasks in real time using case-insensitive, whitespace-separated AND matching against each task's filename and URL.

#### Scenario: Multi-keyword case-insensitive AND filtering
- **WHEN** the user types `ubuntu iso` into the toolbar filter input
- **THEN** the panel SHALL display only tasks whose combined `filename` and `url` contain both `ubuntu` and `iso` (case-insensitively) and hide all non-matching tasks

#### Scenario: Live filtering on task creation and updates
- **WHEN** a filter query is active and a new task is created or an existing task's `filename` or `url` updates via `TaskSyncRemote`
- **THEN** the panel SHALL evaluate the task against the active filter and show or hide it accordingly

#### Scenario: Distinct empty-filter state and clear controls
- **WHEN** at least one task exists in the panel but zero tasks match the active keyword filter
- **THEN** the panel SHALL show a distinct "no matching download tasks" empty state rather than the "no download tasks" message
- **AND** clearing the input via the clear (`x`) button or pressing `Escape` when the history dropdown is closed SHALL restore all tasks to view

#### Scenario: Responsive toolbar layout and fresh initial state
- **WHEN** the downloads panel opens
- **THEN** the toolbar filter input SHALL start empty so previously used queries do not silently hide downloads
- **AND** the filter control SHALL share the `#toolbar` row when space permits and wrap cleanly onto a second toolbar row on narrow viewports, styled consistently in both light and dark themes

### Requirement: WYSIWYG selection and bulk actions under active filtering
When a keyword filter hides tasks in the downloads panel, selection tools and bulk toolbar actions SHALL operate only on visible matching tasks so hidden tasks are never silently modified or removed.

#### Scenario: Hidden tasks are deselected automatically
- **WHEN** one or more tasks are selected and a keyword filter change hides some of those tasks
- **THEN** the hidden tasks SHALL be deselected and selection toolbar button disabled states SHALL be recalculated from remaining visible selections

#### Scenario: Select all and Shift-click range operate on visible tasks
- **WHEN** a keyword filter is active and the user clicks `#select-all` or performs a `Shift+Click` range selection
- **THEN** only visible matching tasks SHALL be toggled or included in the selection range

#### Scenario: Clear completed and clear failed act only on visible tasks
- **WHEN** a keyword filter is active and the user clicks `#clear-completed-tasks` or `#clear-failed-tasks`
- **THEN** only visible matching completed or failed tasks SHALL be cleared, leaving hidden tasks untouched

### Requirement: Persisted keyword filter history in the toolbar
The downloads panel toolbar filter SHALL maintain a persisted history of recent keyword queries in `browser.storage.local` and expose them through a custom upward-opening dropdown anchored above the toolbar filter input.

#### Scenario: Recording queries without mid-keystroke noise
- **WHEN** the user commits a non-empty trimmed filter query by pressing `Enter`, blurring the filter input, or clicking a task or toolbar action while the filter is active
- **THEN** the panel SHALL save the query to `browser.storage.local` at the front of the history list, deduplicating case-insensitively and capping the list at 20 entries
- **AND** intermediate partial keystrokes SHALL NOT be recorded as separate history entries

#### Scenario: Upward-opening history dropdown interaction and management
- **WHEN** the user focuses the filter input, clicks the history toggle, or presses `ArrowDown` while history entries exist
- **THEN** a themed upward-opening dropdown SHALL appear above `#toolbar` listing matching recent queries newest-first
- **AND** the user SHALL be able to select an entry via click or `ArrowUp`/`ArrowDown` + `Enter`, remove an individual entry via its remove button, or clear all history entries via a Clear history action
- **AND** pressing `Escape` while the dropdown is open SHALL close the dropdown without clearing the current filter text

### Requirement: Default standalone downloads panel window
The extension SHALL default `iconClickAction` to `'window'` so clicking the extension toolbar icon opens the downloads panel in a standalone `type: 'popup'` browser window, while retaining toolbar popup (`default`), dedicated tab (`tab`), and sidebar (`sidebar`) as selectable options in Options.

#### Scenario: Clicking toolbar icon opens standalone panel window by default
- **WHEN** a user has not customized `iconClickAction` and clicks the extension toolbar icon
- **THEN** the extension SHALL open `panel/panel.html` in a standalone `type: 'popup'` window via `openPanelIn('window')`

#### Scenario: Alternate icon click modes remain selectable
- **WHEN** the user selects `default` (toolbar popup), `tab`, or `sidebar` for `iconClickAction` in Options
- **THEN** the extension SHALL honor the selected mode as before

### Requirement: Standalone panel window sizing, persistence, activation, and responsive width
The standalone downloads panel window SHALL open at a comfortable default size, remember its resized bounds, restore cleanly when minimized, and avoid horizontal overflow when resized narrow.

#### Scenario: Comfortable default dimensions and bounds persistence
- **WHEN** the standalone downloads panel window opens with no saved extents
- **THEN** it SHALL open at a default size of `640x480`
- **AND** when the user resizes or moves the standalone panel window and reopens it later, its saved bounds SHALL be restored

#### Scenario: Re-clicking toolbar icon restores minimized standalone panel window
- **WHEN** a standalone downloads panel window is already open and minimized and the user triggers `openPanelIn('window')`
- **THEN** `activateWindow()` SHALL restore the window from minimized state (`state: 'normal'`) and focus it rather than opening a duplicate window or leaving it minimized

#### Scenario: Narrow standalone window does not overflow horizontally
- **WHEN** the standalone downloads panel window is resized narrower than `450px`
- **THEN** `#panel-size-request` SHALL NOT force a `450px` minimum horizontal overflow in standalone window/tab/sidebar contexts, while toolbar popup mode continues to request its `450px` popup width

### Requirement: Contextual selection bar for batch operations
When task selection is enabled and one or more tasks are selected, the main downloads panel SHALL display a contextual selection bar showing the selected task count, labeled batch action buttons for **Start**, **Pause/Stop**, **Remove**, and **Search filename**, and a clear-selection button. When zero tasks are selected, the contextual selection bar SHALL be hidden. The toolbar SHALL NOT show permanently disabled duplicate bare-icon buttons for those selection actions.

#### Scenario: Selection bar appears and updates count dynamically
- **WHEN** the user selects one or more tasks (via click, `Ctrl/Cmd+Click`, `Shift+Click`, `#select-all`, or `Ctrl/Cmd+A`)
- **THEN** the contextual selection bar SHALL become visible with the current selected task count
- **AND** when the user clicks the clear-selection button, removes the last selected task, or hides all selected tasks via filtering, the selection bar SHALL hide automatically

#### Scenario: Eligibility-aware batch action buttons
- **WHEN** one or more tasks are selected
- **THEN** **Start** SHALL be enabled only when at least one selected task can be started (`paused` or `failed`)
- **AND** **Pause/Stop** SHALL be enabled only when at least one selected task can be paused or stopped (`downloading` or `queued`)
- **AND** **Remove** SHALL remain enabled for any non-empty selection and respect `skipConfirmRemoveTask`
- **AND** **Search filename** SHALL remain hidden when no filename search engines are configured and otherwise enabled when at least one task is selected

#### Scenario: Extra batch actions remain deferred
- **WHEN** tasks are selected in the panel
- **THEN** single-task actions not in the existing batch set (such as Delete file, Reset, and Copy link) SHALL remain accessible on each task row rather than adding extra buttons to the selection bar

### Requirement: Selection-aware task context menu
When the user opens the context menu on a task row that is part of an active multi-selection (two or more selected tasks), invoking a task action SHALL apply to all selected tasks that are eligible for that action, prompting once for batch confirmations when required. When the user right-clicks an unselected task or when only one task is selected, the context menu SHALL act only on the right-clicked task.

#### Scenario: Multi-selection context menu applies to eligible selected tasks
- **WHEN** two or more tasks are selected and the user right-clicks one of the selected tasks and chooses an eligible action
- **THEN** the panel SHALL execute that action on every selected task for which that action is shown
- **AND** actions requiring confirmation (`remove` when unfinished tasks are included and `skipConfirmRemoveTask` is `false`, `stop` when any targeted task has progress, `reset` when any targeted task has progress) SHALL prompt at most once for the batch

#### Scenario: Single-task or unselected context menu stays scoped to clicked task
- **WHEN** the user right-clicks a task that is not part of a multi-selection
- **THEN** invoking a context menu action SHALL affect only that single task

### Requirement: Selection keyboard shortcuts
The main downloads panel SHALL support `Ctrl/Cmd+A` to select all visible matching tasks and `Escape` to clear the current selection when focus is not inside a text input, dialog, or open filter history dropdown.

#### Scenario: Ctrl/Cmd+A selects visible tasks without hijacking text inputs
- **WHEN** task selection is enabled and the user presses `Ctrl+A` (or `Cmd+A` on macOS) while focus is not inside an editable input or open edit modal
- **THEN** all currently visible tasks matching the active state and keyword filters SHALL be selected and default browser text selection SHALL be prevented
- **AND** when focus is inside `#task-filter-input` or the edit modal, `Ctrl/Cmd+A` SHALL behave as standard text selection

#### Scenario: Escape clears selection without interfering with filter or modal
- **WHEN** one or more tasks are selected and the user presses `Escape` while focus is not inside `#task-filter-input`, the filter history dropdown is closed, and the edit modal is closed
- **THEN** the current selection SHALL be cleared and the contextual selection bar SHALL hide

### Requirement: State filter chips combined with keyword filter
The main downloads panel SHALL provide compact state filter chips (`All`, `Active`, `Paused`, `Completed`, `Failed`) where `Active` matches tasks in `downloading`, `saving`, or `queued` state. The selected state filter SHALL combine with the existing keyword filter using logical AND, and all selection and bulk-clear actions SHALL operate strictly on visible tasks matching both filters.

#### Scenario: Combined state and keyword filtering
- **WHEN** the user selects a state filter chip (for example `Failed`) and enters keyword text (for example `ubuntu`)
- **THEN** the panel SHALL display only tasks matching both the selected state category and all keywords in their `filename` or `url`
- **AND** if a task's `state` changes while a state filter is active, the panel SHALL re-evaluate that task's visibility immediately

#### Scenario: WYSIWYG selection and bulk actions under state filtering
- **WHEN** a state filter hides one or more tasks
- **THEN** hidden tasks SHALL be deselected automatically and `#select-all`, `Ctrl/Cmd+A`, `Shift+Click`, `#clear-completed-tasks`, and `#clear-failed-tasks` SHALL operate only on visible matching tasks

#### Scenario: Empty filtered state and responsive layout
- **WHEN** at least one task exists in the panel but zero tasks match the combined state and keyword filter
- **THEN** the panel SHALL display the distinct empty-filtered message (`emptyFilteredTasks`)
- **AND** the state filter chips SHALL wrap cleanly in narrow standalone windows in both light and dark themes
