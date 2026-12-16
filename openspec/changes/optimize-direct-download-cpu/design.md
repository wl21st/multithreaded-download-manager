# Design

## Context

Under concurrent multi-connection downloads (`MultithreadedTask` + `DirectFileChunkStorage` + `StreamsConnection`/`StreamFilterConnection` + `native-host`), codebase inspection identified six concrete bugs and CPU hotspots:

1. **Bug — Unthrottled UI/IPC progress flood (`src/background/multithreaded-task.ts`, `src/panel/panel.ts`)**: `runDirectPump()` calls `this.syncProgress(this.getProgress(chunks))` on every network chunk (unlike the 1s `Timer` in the legacy path), flooding `browser.runtime.sendMessage` and `<canvas>`/DOM repaints hundreds of times per second.
2. **Bug — Double Base64 decode + 350K-char scan in `native-host` (`native-host/lib/protocol.mjs`, `native-host/lib/fs-ops.mjs`)**: `validateRequest()` runs `hasInvalidUnicodeOrNul()` over every Base64 character and calls `Buffer.from(params.dataBase64, 'base64')` solely to check byte length, then `writeChunk()` decodes `dataBase64` a second time.
3. **Bug — Uncoalesced small `writeChunk` frames (`src/background/multithreaded-task.ts`)**: `StreamsConnection.prepare()` / `StreamFilter.ondata` deliver ~16–64 KiB network chunks and `runDirectPump()` immediately ships each one as its own `writeChunk` IPC instead of coalescing toward `DIRECT_MAX_WRITE_FRAME_BYTES`.
4. **Bug — O(N²) buffer copying on both sides (`src/background/connection.ts`, `native-host/lib/protocol.mjs`)**: `Connection.read(maxBytes)` calls `concatTypedArray(this.pendingData)` (up to 2 MiB) on every slice; `FrameDecoder.push()` calls `Buffer.concat([this.buffer, buf])` on every ~64 KiB `stdin` read.
5. **Bug — Backpressure suspend/resume thrashing & redundant `prepare()` (`src/background/multithreaded-task.ts`)**: `updateDirectBackpressure()` toggles `setPaused(true/false)` at the exact 4 MiB ceiling with no hysteresis, and `runDirectPump()` calls `conn.prepare()` on all connections on every pump.
6. **Low-hanging fruit — Base64 stack-spread & conservative `256 KiB` frame cap (`src/background/native-host-client.ts`, `native-host/lib/protocol.mjs`)**: `uint8ArrayToBase64()` spreads 32,768 integers into `String.fromCharCode(...data.subarray(...))` before `btoa()`, and `MAX_WRITE_CHUNK_BYTES = 256 KiB` leaves ~2/3 of Firefox's 1 MiB Native Messaging limit unused.

## Goals / Non-Goals

**Goals:**
- Establish reproducible before/after performance baseline benchmarks for both `native-host` (pipe + fs writes) and the extension transfer pipeline (concurrent downloads, IPC rate, backpressure toggles, JS CPU time).
- Cut Node `native-host` CPU from ~100% saturation to **< 30% CPU** at equivalent throughput.
- Cut Firefox CPU from ~150% to **< 50% CPU** at equivalent throughput.
- Achieve **>= 80% full `writeChunk` frames** (target `512 KiB`) and **<= 4 `progress` updates/sec per task**.
- Preserve all `direct-file-storage` durability, bounded-buffering, and crash-recovery guarantees.

**Non-Goals:**
- Replacing Native Messaging with a localhost HTTP/WebSocket binary server (deferred unless Phase 1 benchmarks show Native Messaging JSON/Base64 remains a bottleneck after fixing the bugs above).
- Changing `checkpoint()` durability semantics or `.part`/`.meta.json` on-disk formats.

## Decisions

### Decision 1: Baseline-first measurement before code edits
Add standalone baseline scripts/tests first:
- A `native-host` pipe benchmark spawning `native-host/host.mjs` with concurrent tasks writing 256–512 MiB (testing both small 32 KiB and full 256/512 KiB frames) and reporting throughput (MB/s), `cpuUsage()`, frames/sec, and average bytes/frame.
- An extension-pipeline benchmark using `tests/helpers/range-server.ts` + `MultithreadedTask`/`DirectFileChunkStorage` with instrumented `NativeHostClient` and `taskSyncRemote` to count `progress` messages, `writeChunk` calls, average payload size, backpressure pause/resume toggles, and JS CPU time.
- An optional real-Firefox E2E CPU sampling script modeled on `tests/firefox-*-smoke.py`.

### Decision 2: Head-first `Connection.read(maxBytes)` + write coalescing + backpressure hysteresis
- `Connection.read(maxBytes)` will dequeue from `this.pendingData` head-first, only slicing the boundary chunk when `maxBytes` splits a chunk.
- `runDirectPump()` will only dispatch a `writeChunk` for a connection when `connection.bufferedBytes >= writeTarget` (e.g. `DIRECT_MAX_WRITE_FRAME_BYTES`) or when the connection is `done` or a short flush timer (e.g. 100–200 ms) expires.
- `updateDirectBackpressure()` will pause at the high-water mark (`DIRECT_MAX_INFLIGHT_BYTES` / `MAX_DIRECT_TASK_BUFFERED_BYTES`) and resume only after queued bytes drop below a low-water mark (e.g. 50%).

### Decision 3: Throttle `syncProgress()` in `runDirectPump()`
Rate-limit `syncProgress()` to at most once every 250 ms during active pumping, with a final sync on completion/pause/error, matching the bounded UI update model of the legacy `Timer` path.

### Decision 4: Single-decode `writeChunk` & chunk-list `FrameDecoder` in `native-host`
- `validateRequest()` will decode `params.dataBase64` once (skipping `hasInvalidUnicodeOrNul` on Base64 payload) and pass the decoded `Buffer` (`params.dataBuffer`) to `writeChunk()`.
- `FrameDecoder.push()` will push incoming chunks into an array and `Buffer.concat` only when `totalBytes >= 4 + msgLength`.

### Decision 5: Raise `MAX_WRITE_CHUNK_BYTES` to `512 KiB` and modernize `uint8ArrayToBase64()`
- `512 KiB` raw encodes to ~699 KB of Base64 JSON, staying safely below Firefox's 1 MiB Native Messaging limit while halving per-frame IPC and JSON overhead.
- `uint8ArrayToBase64()` will prefer `(data as any).toBase64()` when available, falling back to a non-spread encoder.

## Risks / Trade-offs

- **Write coalescing latency**: Holding <512 KiB in `pendingData` briefly on slow links could delay disk writes if not flushed; mitigated by flushing immediately on `connection.done` and a short ~150 ms flush timer.
- **Native Messaging 1 MiB limit**: `512 KiB` raw + Base64 + JSON envelope is ~700 KB (< 70% of 1 MiB), leaving ample headroom.
- **Unit test compatibility**: Existing unit tests in `tests/unit/native-host-protocol.test.ts` or `tests/unit/connection-backpressure.test.ts` may assert `256 KiB` or `validateRequest` return shape; these will be updated alongside the implementation.
