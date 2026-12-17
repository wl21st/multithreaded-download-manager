# Proposal

## Why

Concurrent multi-connection downloads using DirectFile storage saturate CPU in both Firefox (~150% CPU) and the Node `native-host` (~100% CPU) due to unthrottled per-chunk UI progress IPC, uncoalesced small `writeChunk` frames, O(N²) buffer copying on both ends, backpressure suspend/resume thrashing, and double Base64 decoding plus full-string validation scans on every chunk in `native-host`. Fixing these bottlenecks and establishing a repeatable before/after performance baseline will cut CPU overhead dramatically while preserving `direct-file-storage` durability and bounded-buffering guarantees.

## What Changes

- **Performance baseline benchmarks**: Add reproducible before/after benchmarks for (1) `native-host` pipe throughput & CPU usage, (2) extension-side concurrent download pipeline CPU, `writeChunk` framing efficiency, backpressure toggles, and `syncProgress` rate, and (3) optional real-Firefox multi-download CPU sampling.
- **Extension hot-path fixes**:
  - Throttle `syncProgress()` in `runDirectPump()` (e.g., max every 250 ms) so `<canvas>` and DOM repaints are not triggered on every network chunk.
  - Coalesce small `Connection` chunks in `runDirectPump()` toward the write frame target before dispatching `writeChunk`, and add backpressure hysteresis (pause at high-water mark, resume at low-water mark) plus avoid redundant `conn.prepare()` calls.
  - Replace O(N²) `concatTypedArray(this.pendingData)` + `.slice()` in `Connection.read(maxBytes)` with head-first chunk consumption.
  - Optimize `uint8ArrayToBase64()` (use `Uint8Array.prototype.toBase64()` when available, with a non-spread fallback) and raise `MAX_WRITE_CHUNK_BYTES` from `256 KiB` to `512 KiB` (safely under Firefox's 1 MiB Native Messaging limit).
- **Native host hot-path fixes**:
  - Eliminate the duplicate `Buffer.from(dataBase64, 'base64')` decode and 350K-character `hasInvalidUnicodeOrNul` loop on `dataBase64` between `validateRequest()` and `writeChunk()`.
  - Replace O(N²) `Buffer.concat` per stdin chunk in `FrameDecoder.push()` with a chunk list assembled only once a full frame is buffered.
  - Align `MAX_WRITE_CHUNK_BYTES` to `512 KiB`.

## Capabilities

### New Capabilities

<!-- None; this change optimizes an existing capability and adds verification benchmarks. -->

### Modified Capabilities

- `direct-file-storage`: Refine bounded-buffering and transfer-pipeline requirements to cover backpressure hysteresis, write-frame coalescing up to the configured frame limit, and throttled progress reporting without weakening durability or recovery invariants.

## Impact

- Extension background & UI: `src/background/multithreaded-task.ts`, `src/background/connection.ts`, `src/background/native-host-client.ts`, `src/background/direct-chunk-storage.ts`, `src/panel/panel.ts`
- Native host: `native-host/lib/protocol.mjs`, `native-host/lib/fs-ops.mjs`
- Tests & benchmarks: new baseline benchmark script(s) under `scripts/` or `tests/perf/` and updated unit/integration tests under `tests/unit/` and `tests/integration/`
