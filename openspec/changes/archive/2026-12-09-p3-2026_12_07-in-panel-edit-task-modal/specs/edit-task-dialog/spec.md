# Spec Delta

## Purpose

Defines instant in-panel Edit Task modal behavior when opening **Edit** from `panel/panel.html`, eliminating `browser.windows.create` overhead while preserving editable, read-only, suggestion, and keyboard interactions.

## ADDED Requirements

### Requirement: Panel Edit opens an in-panel modal without spawning a popup window
When the user activates **Edit** on a task inside `panel/panel.html` (via the task row button or panel context menu), the extension MUST display an in-panel Edit Task modal using the task's in-memory state instead of calling `browser.windows.create` / `openPopupWindow`.

#### Scenario: Editing an editable task from the panel
- **WHEN** the user clicks Edit on a paused, downloading, queued, or failed task in `panel/panel.html`
- **THEN** the in-panel Edit modal opens immediately without calling `openPopupWindow`, populates all fields, Top 5 filename suggestions, metadata labels, and preset memory, focuses the primary **OK** button, and submits changes via `editTaskData` on **OK** or `Enter`

#### Scenario: Editing a completed or non-editable task from the panel
- **WHEN** the user clicks Edit on a completed or saving task in `panel/panel.html`
- **THEN** the in-panel Edit modal opens in `.readonly` mode with disabled selects, read-only inputs, hidden **OK** button, and **Close** button, and ignores `Enter` submission

### Requirement: In-panel Edit modal dismisses cleanly without closing the panel
Cancelling, pressing `Escape`, clicking the backdrop, or submitting an edit in the in-panel Edit modal MUST close only the modal and keep `panel/panel.html` open, and MUST reset transient form state before opening another task.

#### Scenario: Dismissing modal with Escape or Cancel and opening a second task
- **WHEN** the user opens Edit on task A (which has a referrer/checksum or is `.readonly`), dismisses via `Escape` or **Cancel**, and opens Edit on task B (which has no referrer/checksum and is editable)
- **THEN** `panel.html` remains open, task A's values and `.readonly` state do not leak into task B, and if a task is removed while being edited, the modal closes automatically
