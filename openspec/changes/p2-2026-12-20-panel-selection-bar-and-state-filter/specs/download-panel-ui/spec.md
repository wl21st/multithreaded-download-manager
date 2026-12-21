# Spec Delta

## Purpose

Defines interactive ergonomics for batch selection and filtering in the main downloads panel, including a contextual selection action bar, selection-aware context menus, selection keyboard shortcuts, and state filter chips combined with keyword search.

## ADDED Requirements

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
