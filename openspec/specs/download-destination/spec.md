# download-destination Specification

## Purpose

Let users choose a global destination whose filesystem holds downloaded payload bytes from the first write through completion, including external drives with limited space elsewhere.

## Requirements

### Requirement: Global destination configuration
The system SHALL offer an explicit absolute destination folder and an OS Downloads-folder mode, plus an optional subfolder accepting a relative or absolute path. When the subfolder is absolute or contains `..`, the system MUST resolve it to a canonical absolute path, display that path, and validate it exists and is writable. It MUST show the active mode and MUST NOT equate the OS Downloads folder with Firefox's download folder.

#### Scenario: Explicit external destination
- **WHEN** the user configures an absolute folder on a mounted external volume
- **THEN** new downloads place partial files and resume metadata on that destination filesystem
- **AND** browser-managed storage holds no new payload segments for those downloads

#### Scenario: System Downloads mode
- **WHEN** the user chooses the system Downloads-folder mode
- **THEN** the resolved location is shown before downloading
- **AND** a resolution failure requires an explicit configured folder rather than an undocumented fallback

#### Scenario: Subfolder is absolute or contains parent traversal
- **WHEN** the user configures the optional subfolder as an absolute path or as a relative path containing `..` segments
- **THEN** the system resolves it to a canonical absolute destination path and displays that resolved path
- **AND** it validates that the resolved directory exists and is writable before accepting or starting transfers

### Requirement: Destination validation before transfer
The system MUST validate that the resolved destination directory already exists and passes a real writability check before requesting download payload data. Invalid, unresolvable, non-existent, read-only, or unavailable destination settings MUST produce an actionable error without silently selecting another drive, creating a substitute root directory on a parent filesystem, or starting browser staging.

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

The system MUST keep generated filenames and per-task template subdirectories confined within the task's resolved destination root. It MUST reject absolute filename overrides, `..` traversal, and symlink redirection outside that resolved destination root, and MUST NOT overwrite unrelated files during naming or finalization.

#### Scenario: Filename attempts to escape the destination

- **WHEN** an incoming or user-provided filename resolves outside the selected destination
- **THEN** the task rejects that path before creating or replacing files

#### Scenario: Requested final filename is available

- **WHEN** native finalization can publish the completed download under the requested filename
- **THEN** it uses that filename without a suffix

#### Scenario: Existing destination filename

- **WHEN** native finalization finds the requested filename occupied
- **THEN** it tries `_001`, `_002`, and successive suffixes up to `_999` in the same directory and uses the first available name
- **AND** it places the suffix before the extension, as in `report_001.pdf`, or at the end for a filename without an extension
- **AND** the existing files remain unchanged

#### Scenario: Two downloads finalize with the same filename

- **WHEN** two completed native downloads try to publish the same filename concurrently
- **THEN** each successful finalization produces a distinct final path and preserves both payloads
- **AND** each task shows the filename that was actually published

#### Scenario: All filename candidates are occupied

- **WHEN** the requested name and every numbered candidate are occupied
- **THEN** finalization reports a conflict and retains the partial payload for retry

### Requirement: Unicode-safe destination and file paths
Destination roots, optional subfolders, and filenames MUST preserve valid Unicode/UTF-8 path names (including CJK, accented/combining characters, fullwidth spaces, and astral-plane emoji) end-to-end across settings, native messaging transport, OS folder pickers and launchers, checkpoints, and finalization without lossy ASCII transliteration, codepage corruption, or splitting multi-byte characters or grapheme clusters. Lone UTF-16 surrogates and NUL bytes MUST be rejected.

#### Scenario: Non-ASCII destination folder and filename
- **WHEN** the user selects a destination path and downloads a file containing CJK, accented, or emoji characters
- **THEN** the helper validates the destination, writes `.part` and `.meta.json`, finalizes the file, and supports open, reveal, and delete actions using the exact Unicode path without mangling or framing errors
