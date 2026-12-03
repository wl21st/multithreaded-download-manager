# Spec Delta

## Purpose

Let users choose a global destination whose filesystem holds downloaded payload bytes from the first write through completion, including external drives with limited space elsewhere.

## ADDED Requirements

### Requirement: Global destination configuration
The system SHALL offer a global explicit absolute destination folder and a system Downloads-folder mode, with an optional relative subfolder. It MUST identify which folder mode is in use and MUST NOT claim that the operating system's Downloads folder necessarily equals Firefox's configured download folder.

#### Scenario: Explicit external destination
- **WHEN** the user configures an absolute folder on a mounted external volume
- **THEN** new downloads place partial files and resume metadata on that destination filesystem
- **AND** browser-managed storage holds no new payload segments for those downloads

#### Scenario: System Downloads mode
- **WHEN** the user chooses the system Downloads-folder mode
- **THEN** the resolved location is shown before downloading
- **AND** a resolution failure requires an explicit configured folder rather than an undocumented fallback

### Requirement: Destination validation before transfer
The system MUST validate that a destination is available and writable before requesting download payload data. Invalid, relative, or unavailable absolute destination settings MUST produce an actionable error without silently selecting another drive or starting browser staging.

#### Scenario: External volume is unavailable
- **WHEN** a download starts with its configured external destination unmounted
- **THEN** the task reports that the destination is unavailable
- **AND** it requests no payload data and creates no substitute directory on the parent filesystem

#### Scenario: Invalid absolute folder setting
- **WHEN** the explicit destination value is relative or cannot be used
- **THEN** configuration validation reports the problem
- **AND** the value is not sanitized into a different destination

### Requirement: Stable destination for existing tasks
The system MUST persist the resolved destination identity with each download. Changing the global default SHALL affect new tasks only; resume and restart recovery MUST use the existing task's destination unless the user explicitly requests relocation.

#### Scenario: Global folder changes during a paused task
- **WHEN** a task paused on drive A is resumed after the global default changes to drive B
- **THEN** it resumes its existing partial file on drive A
- **AND** new tasks use drive B

### Requirement: Confined relative filenames
The system MUST keep generated filenames and optional subfolders within the selected destination. It MUST reject absolute filename overrides, traversal, and symlink redirection outside that destination, and MUST NOT overwrite unrelated files during naming or finalization.

#### Scenario: Filename attempts to escape the destination
- **WHEN** an incoming or user-provided filename resolves outside the selected destination
- **THEN** the task rejects that path before creating or replacing files

#### Scenario: Existing destination filename
- **WHEN** the requested completed filename already exists
- **THEN** the download uses a collision-free filename or reports a conflict
- **AND** the existing file remains unchanged
