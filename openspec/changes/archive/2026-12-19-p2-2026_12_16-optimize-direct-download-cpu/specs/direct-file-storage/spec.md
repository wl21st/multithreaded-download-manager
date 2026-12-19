# Spec Delta

## MODIFIED Requirements

### Requirement: Bounded buffering and backpressure
The system MUST enforce documented byte limits for queued payloads across network readers, filesystem transport, and pending writes. Slow storage MUST pause reads with hysteresis instead of thrashing pause/resume state on every write or accumulating data until a time-based flush or completion.

#### Scenario: Destination writes slow down
- **WHEN** incoming data exceeds the sustained filesystem write rate
- **THEN** queued payload remains within the configured byte bounds
- **AND** incoming reads pause at the high-water limit without discarding acknowledged data
- **AND** reads remain paused until buffered/queued bytes drain below the low-water resume threshold

## ADDED Requirements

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
