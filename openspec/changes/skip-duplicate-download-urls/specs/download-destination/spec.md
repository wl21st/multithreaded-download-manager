# Spec Delta

## MODIFIED Requirements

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
