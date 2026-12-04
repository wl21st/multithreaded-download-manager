# direct-file-storage Specification

## Purpose

Store multiconnection downloads directly on their destination filesystem with bounded buffering, reliable recovery, and completion that does not require another full payload copy.

## Requirements

### Requirement: One destination payload file
New downloads MUST write received ranges at their offsets into one partial payload file on the destination filesystem. They MUST NOT stage payloads in IndexedDB, an origin-private filesystem on another drive, or a second full-sized export file. Task metadata MAY remain in browser storage.

#### Scenario: Large download with limited browser-storage space
- **WHEN** the download is larger than the browser-storage drive's free space and the chosen destination has enough space
- **THEN** destination storage capacity governs payload writes
- **AND** browser-storage usage does not grow proportionally to payload size

#### Scenario: Out-of-order ranges
- **WHEN** several connections deliver nonoverlapping file ranges out of order
- **THEN** the partial file contains each accepted range at its assigned offset
- **AND** no segment concatenation or full-sized intermediate export is required

### Requirement: Bounded buffering and backpressure
The system MUST enforce documented byte limits for queued payloads across network readers, filesystem transport, and pending writes. Slow storage MUST pause reads or otherwise apply bounded backpressure instead of accumulating data until a time-based flush or download completion.

#### Scenario: Destination writes slow down
- **WHEN** incoming data exceeds the sustained filesystem write rate
- **THEN** queued payload remains within the configured byte bounds
- **AND** incoming reads are throttled or suspended without discarding acknowledged data

### Requirement: Durable resume state
Resume checkpoints MUST record only ranges durably committed to the partial file, with a stable task identity and versioned metadata. Recovery MUST validate the destination, partial file, and checkpoint consistency before reusing bytes; missing or inconsistent state MUST NOT be silently treated as completed data.

#### Scenario: Process stops during a write
- **WHEN** the browser or filesystem integration restarts after an interrupted write
- **THEN** only checkpointed ranges are reused
- **AND** any uncheckpointed tail is revalidated or downloaded again

#### Scenario: Resume file is missing or changed
- **WHEN** the stored checkpoint does not match the available partial file
- **THEN** the task reports a recovery error and preserves remaining evidence
- **AND** it does not fill gaps with implicit zeros and mark the task completed

### Requirement: Completion without payload copying
The system MUST verify coverage, expected length when known, and any supplied checksum before reporting completion. Finalization MUST use a same-filesystem operation without copying the entire payload. If that cannot be done safely, it MUST fail recoverably rather than fall back to a cross-filesystem copy.

#### Scenario: Successful finalization
- **WHEN** all required ranges and checksum verification succeed
- **THEN** the partial file becomes the completed destination file without a second full payload allocation
- **AND** the final path and completed state remain recoverable after a restart

#### Scenario: Checksum mismatch or finalization failure
- **WHEN** checksum verification fails or the final file cannot be published safely
- **THEN** the task reports a specific failure and retains recoverable data
- **AND** it does not expose the task as successfully completed

### Requirement: Explicit filesystem failure handling
Disk-full errors, volume removal, permission loss, and filesystem integration disconnection MUST stop further admissions and writes for the affected task and produce an actionable task error. They MUST NOT trigger fallback to browser payload storage or an unbounded memory queue.

#### Scenario: Destination disappears during transfer
- **WHEN** an active destination volume becomes unavailable
- **THEN** the task stops its affected transfers and pending writes safely
- **AND** resume requires revalidating the original destination and committed ranges

#### Scenario: Filesystem integration is missing
- **WHEN** a new direct-storage download has no working filesystem integration
- **THEN** it requests setup or reports an unavailable-backend error before payload transfer
- **AND** it does not silently select a legacy staging backend

### Requirement: Completed native file actions
The system SHALL support opening, revealing, and explicitly deleting its completed destination files without requiring Firefox download-history identifiers. Removing a completed task from the list MUST preserve its file unless the user explicitly requests file deletion.

#### Scenario: Remove task versus delete file
- **WHEN** the user removes a completed task from the list
- **THEN** its destination file remains intact
- **AND** the explicit delete-file action is required to remove that file

### Requirement: Explicit legacy payload transition
Existing staged tasks MUST retain their original data until an explicit migration or restart decision is made. The system MUST explain their current storage location and the transition's disk-space requirements, and MUST NOT silently restart, discard, or duplicate their payloads.

#### Scenario: Upgrade finds a paused staged download
- **WHEN** startup discovers a legacy task with staged payload bytes
- **THEN** it preserves those bytes and offers a clearly described transition
- **AND** it does not automatically launch another full-payload download or claim that the task already uses direct storage
