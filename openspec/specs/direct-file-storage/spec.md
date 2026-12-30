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
The system MUST enforce documented byte limits for queued payloads across network readers, filesystem transport, and pending writes. Slow storage MUST pause reads with hysteresis instead of thrashing pause/resume state on every write or accumulating data until a time-based flush or completion.

#### Scenario: Destination writes slow down
- **WHEN** incoming data exceeds the sustained filesystem write rate
- **THEN** queued payload remains within the configured byte bounds
- **AND** incoming reads pause at the high-water limit without discarding acknowledged data
- **AND** reads remain paused until buffered/queued bytes drain below the low-water resume threshold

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

### Requirement: No redundant stream reader re-triggers
The transfer pump MUST NOT redundantly re-trigger active stream readers on every pump cycle.

#### Scenario: Active reader during sustained transfer
- **WHEN** a stream reader is already active while the transfer pump cycles
- **THEN** the pump does not invoke `conn.prepare()` again until needed

### Requirement: Coalesced write framing and throttled progress reporting
The direct-storage transfer pump SHALL coalesce small incoming network chunks toward the configured write frame size (target `512 KiB`, within the 1 MiB Native Messaging limit) before dispatching `writeChunk` requests (flushing remainder bytes on stream completion or a short flush timeout), and SHALL throttle background-to-UI progress updates to at most 4 updates/sec per task so panel rendering does not scale linearly with network chunk frequency.

#### Scenario: Concurrent downloads receive small network chunks
- **WHEN** multiple concurrent connections deliver small network chunks (such as 16–64 KiB)
- **THEN** the transfer pump coalesces buffered bytes up to the write frame limit before sending `writeChunk` frames (achieving >= 80% average frame utilization under sustained load)
- **AND** UI progress updates are rate-limited to <= 4 updates/sec per task rather than emitted on every individual network chunk

### Requirement: Single-decode framing and linear buffer assembly
The extension-to-native-host pipeline SHALL avoid quadratic (`O(N²)`) buffer concatenation when slicing connection buffers or reassembling Native Messaging frames, and `native-host` SHALL decode each `writeChunk` Base64 payload at most once without running character-by-character UTF-16 surrogate scans over Base64 data.

#### Scenario: Sustained concurrent chunk writes
- **WHEN** `Connection.read(maxBytes)` extracts a write frame or `FrameDecoder.push()` reassembles stdin pipe chunks
- **THEN** buffered chunks are consumed/assembled without repeatedly copying already-queued bytes
- **AND** `native-host` validates and writes `writeChunk` payloads with a single `Buffer.from(..., 'base64')` decode

### Requirement: Performance targets and baseline verification
The change MUST include reproducible before/after baseline benchmarks covering both `native-host` pipe/filesystem writes and the extension concurrent-download pipeline, verifying that concurrent direct-storage downloads meet CPU and IPC efficiency targets without throughput regression.

#### Scenario: Before and after baseline comparison
- **WHEN** the baseline benchmarks are run under concurrent multi-download load
- **THEN** `native-host` CPU usage stays below 30% (down from ~100% single-core saturation)
- **AND** Firefox CPU usage stays below 50% (down from ~150%)
- **AND** aggregate download throughput is maintained or improved with all `direct-file-storage` durability and recovery tests passing

### Requirement: Single shared transfer open per task
The system MUST serialize transfer-open requests for one direct-storage task. Concurrent callers that need an open transfer MUST share one in-flight open, MUST resolve to the same destination identity (`taskUuid` and partial-file paths), and MUST NOT issue a second native-host open for that task while an open is pending or already established.

#### Scenario: Concurrent first open with no destination
- **WHEN** two callers request an open transfer for a task with no destination at the same time
- **THEN** both callers receive the same destination identity
- **AND** the native host receives exactly one open request for that task

#### Scenario: Concurrent resume while the transfer is closed
- **WHEN** a task with an existing destination has no open transfer and two callers (for example, load and checksum verification) request one at the same time
- **THEN** the native host receives exactly one open request
- **AND** both callers operate on the same open transfer

#### Scenario: Abort while an open is pending
- **WHEN** a transfer abort is requested while an open for the same task is still pending
- **THEN** the abort takes effect after the open completes
- **AND** the transfer is closed and the native host session for that task is aborted

### Requirement: Bounded native-host request time
Every native-host request other than the interactive folder picker MUST complete or fail within a bounded time. When the bound expires, the request MUST fail with a timeout error, the helper connection MUST be torn down so the helper closes its open sessions, and each affected transfer MUST report an actionable error. Transfers interrupted this way MUST remain resumable from their durable checkpoint. A reply that arrives after its request timed out MUST be ignored.

#### Scenario: Quick command never answers
- **WHEN** a quick native-host request such as `openTask`, `writeChunk`, or `checkpoint` receives no reply within its bound
- **THEN** the request fails with a timeout error
- **AND** the helper connection is torn down
- **AND** the affected transfer reports an error that explains the helper stopped responding

#### Scenario: Pause while the helper is stalled
- **WHEN** a user pauses a direct-storage task while a checkpoint request is unanswered
- **THEN** the pause completes once the bound expires and the transfer is closed
- **AND** the task reports the helper timeout as its error instead of pausing silently
- **AND** its last durable checkpoint is preserved so the task can resume from it

#### Scenario: Long verification or finalization
- **WHEN** `verifyChecksum` or `finalizeTask` is still running after the quick-command bound
- **THEN** the request continues to run until its longer bound expires
- **AND** it is not reported as a timeout before that bound

#### Scenario: Folder picker awaiting the user
- **WHEN** a folder picker is open and the user has not yet chosen a folder
- **THEN** no timeout applies to the picker request

#### Scenario: Late reply after a timeout
- **WHEN** a reply arrives for a request that already timed out
- **THEN** the reply is ignored and does not resolve or reject any other request
