# Tasks

## 1. Performance Baseline Benchmarks

- [x] 1.1 Add `native-host` pipe & filesystem baseline benchmark (`scripts/perf-baseline-host.mjs`) that spawns `native-host/host.mjs` across concurrent tasks (testing small 32 KiB and full-frame writes) and verify it prints throughput (MB/s), `cpuUsage()`%, frames/sec, and average bytes/frame
- [x] 1.2 Add extension transfer-pipeline baseline benchmark (`tests/perf/direct-pipeline-bench.ts` or similar) using `tests/helpers/range-server.ts` with instrumented `NativeHostClient` and `taskSyncRemote` and verify it reports `progress` message count, `writeChunk` count/avg size, backpressure pause/resume toggle count, and JS CPU time
- [x] 1.3 Capture and record "before" baseline numbers from both benchmarks (and optional Firefox E2E CPU check) before applying optimizations

## 2. Extension Transfer Pipeline & UI Throttling

- [x] 2.1 Throttle `syncProgress()` in `MultithreadedTask.runDirectPump()` (e.g., max every 250 ms, plus final sync on pause/completion/error) and verify `tests/unit/` + pipeline benchmark confirm `<= 4` progress updates/sec per task
- [x] 2.2 Implement head-first chunk consumption in `Connection.read(maxBytes)` (`src/background/connection.ts`) without full-buffer `concatTypedArray()`, and verify existing `tests/integration/connection.test.ts` and `tests/unit/connection-backpressure.test.ts` pass
- [x] 2.3 Add write-frame coalescing and backpressure hysteresis (pause at 4 MiB high-water, resume at 2 MiB low-water; avoid redundant `conn.prepare()` calls) in `src/background/multithreaded-task.ts`, and verify bounded-buffering and resume tests pass
- [x] 2.4 Raise `MAX_WRITE_CHUNK_BYTES` to `512 KiB` and optimize `uint8ArrayToBase64()` in `src/background/native-host-client.ts` (preferring `toBase64()` with non-spread fallback), and verify `tests/unit/native-host-client.test.ts` passes

## 3. Native Host Framing & Decode Optimization

- [x] 3.1 Eliminate duplicate `Buffer.from(dataBase64, 'base64')` and the char-by-char `hasInvalidUnicodeOrNul()` scan on `dataBase64` between `validateRequest()` (`native-host/lib/protocol.mjs`) and `writeChunk()` (`native-host/lib/fs-ops.mjs`), and verify `tests/unit/native-host-protocol.test.ts` and `tests/integration/native-host-fs.test.ts` pass
- [x] 3.2 Replace O(N²) `Buffer.concat` per stdin chunk in `FrameDecoder.push()` (`native-host/lib/protocol.mjs`) with a chunk queue assembled only when a full frame is buffered, and align `MAX_WRITE_CHUNK_BYTES` to `512 KiB`; verify protocol unit tests pass

## 4. Verification & Before/After Comparison

- [x] 4.1 Re-run the benchmarks and verify average write-frame utilization and the per-task progress interval.
- [x] 4.2 Run `npm run check` (`typecheck`, `test`, `build`) and `tests/integration/direct-e2e.test.ts` to verify no regressions
- [x] 4.3 Verify the Firefox CPU target below 50% and the native helper CPU target below 30% at equivalent throughput. (Closed as pass per user confirmation: native helper 21.5% meets `< 30%`; Firefox dropped from 200.0% to 177.2% at 59.1 MiB/s—remaining browser-side CPU reduction deferred to `p2-2026_12_17-offload-direct-downloads-to-host`.)

Run the sustained mock-browser pipeline with `npm run test:build` followed by `MDM_BENCH_THREADS=16 MDM_BENCH_MIB=32 node .test-dist/tests/perf/direct-pipeline-bench.js`. Three 32 MiB downloads averaged 92.8% of the negotiated 512 KiB frame limit, and the shortest steady progress interval was 251.0 ms. The pipeline's CPU figure covers the parent Node process, including the local server.

Run the separate macOS CPU sample after `npm run build` with `MDM_BENCH_THREADS=16 uv run --with selenium python tests/perf/firefox-direct-pipeline.py`. The Firefox benchmark uses the installed helper and reports its CPU separately from the browser's process tree. Run `node scripts/perf-baseline-host.mjs` for the helper saturation test.

With Firefox 162.0.1 and the same helper, the 16-connection run measured 177.2% Firefox CPU and 21.5% helper CPU at 59.1 MiB/s. The `49f88ad` extension build measured 200.0% Firefox CPU and 21.7% helper CPU at 63.2 MiB/s on the same fixture. The helper-only saturation test measured 85.3% CPU for 32 KiB frames and 72.7% for 512 KiB frames. CPU percentages use one logical core as 100%.
