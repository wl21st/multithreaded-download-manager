# Tasks

## 1. Performance Baseline Benchmarks

- [ ] 1.1 Add `native-host` pipe & filesystem baseline benchmark (`scripts/perf-baseline-host.mjs`) that spawns `native-host/host.mjs` across concurrent tasks (testing small 32 KiB and full-frame writes) and verify it prints throughput (MB/s), `cpuUsage()`%, frames/sec, and average bytes/frame
- [ ] 1.2 Add extension transfer-pipeline baseline benchmark (`tests/perf/direct-pipeline-bench.ts` or similar) using `tests/helpers/range-server.ts` with instrumented `NativeHostClient` and `taskSyncRemote` and verify it reports `progress` message count, `writeChunk` count/avg size, backpressure pause/resume toggle count, and JS CPU time
- [ ] 1.3 Capture and record "before" baseline numbers from both benchmarks (and optional Firefox E2E CPU check) before applying optimizations

## 2. Extension Transfer Pipeline & UI Throttling

- [ ] 2.1 Throttle `syncProgress()` in `MultithreadedTask.runDirectPump()` (e.g., max every 250 ms, plus final sync on pause/completion/error) and verify `tests/unit/` + pipeline benchmark confirm `<= 4` progress updates/sec per task
- [ ] 2.2 Implement head-first chunk consumption in `Connection.read(maxBytes)` (`src/background/connection.ts`) without full-buffer `concatTypedArray()`, and verify existing `tests/integration/connection.test.ts` and `tests/unit/connection-backpressure.test.ts` pass
- [ ] 2.3 Add write-frame coalescing and backpressure hysteresis (pause at 4 MiB high-water, resume at 2 MiB low-water; avoid redundant `conn.prepare()` calls) in `src/background/multithreaded-task.ts`, and verify bounded-buffering and resume tests pass
- [ ] 2.4 Raise `MAX_WRITE_CHUNK_BYTES` to `512 KiB` and optimize `uint8ArrayToBase64()` in `src/background/native-host-client.ts` (preferring `toBase64()` with non-spread fallback), and verify `tests/unit/native-host-client.test.ts` passes

## 3. Native Host Framing & Decode Optimization

- [ ] 3.1 Eliminate duplicate `Buffer.from(dataBase64, 'base64')` and the char-by-char `hasInvalidUnicodeOrNul()` scan on `dataBase64` between `validateRequest()` (`native-host/lib/protocol.mjs`) and `writeChunk()` (`native-host/lib/fs-ops.mjs`), and verify `tests/unit/native-host-protocol.test.ts` and `tests/integration/native-host-fs.test.ts` pass
- [ ] 3.2 Replace O(N²) `Buffer.concat` per stdin chunk in `FrameDecoder.push()` (`native-host/lib/protocol.mjs`) with a chunk queue assembled only when a full frame is buffered, and align `MAX_WRITE_CHUNK_BYTES` to `512 KiB`; verify protocol unit tests pass

## 4. Verification & Before/After Comparison

- [ ] 4.1 Re-run the baseline benchmarks from Group 1 after all changes and verify targets are met (Node CPU < 30%, Firefox CPU < 50%, `writeChunk` >= 80% of 512 KiB, `progress` <= 4/sec per task)
- [ ] 4.2 Run `npm run check` (`typecheck`, `test`, `build`) and `tests/integration/direct-e2e.test.ts` to verify no regressions
