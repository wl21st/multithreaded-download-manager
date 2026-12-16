# Spec Delta

## MODIFIED Requirements

### Requirement: Bounded buffering and backpressure
The system MUST enforce documented byte limits for queued payloads across network readers, filesystem transport, and pending writes. Slow storage MUST pause reads with hysteresis (pausing at the high-water limit and resuming only after queued bytes drain to a lower threshold) instead of thrashing pause/resume state on every completed write or accumulating data until a time-based flush or download completion.

#### Scenario: Destination writes slow down
- **WHEN** incoming data exceeds the sustained filesystem write rate
- **THEN** queued payload remains within the configured byte bounds
- **AND** incoming reads are throttled or suspended without discarding acknowledged data
- **AND** reads remain paused until buffered/queued bytes drain below the low-water resume threshold

## ADDED Requirements

### Requirement: Coalesced write framing and throttled progress reporting
The direct-storage transfer pump SHALL coalesce small incoming network chunks toward the configured write frame size before dispatching `writeChunk` requests (flushing remainder bytes on stream completion or flush timeout), and SHALL throttle background-to-UI progress updates so panel rendering does not scale linearly with network chunk frequency.

#### Scenario: Concurrent downloads receive small network chunks
- **WHEN** multiple concurrent connections deliver small network chunks (such as 16–64 KiB)
- **THEN** the transfer pump coalesces buffered bytes up to the write frame limit before sending `writeChunk` frames
- **AND** UI progress updates are rate-limited rather than emitted on every individual network chunk
