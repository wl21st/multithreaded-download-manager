# Spec Delta

## MODIFIED Requirements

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
