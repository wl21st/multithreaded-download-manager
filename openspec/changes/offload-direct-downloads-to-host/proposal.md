# Proposal

## Why

Profiling `feat/optimize-direct-download-cpu` with `tests/perf/firefox-direct-pipeline.py` (3 concurrent tasks × 32 MiB × 4 connections = 96 MiB) shows that even after coalescing `writeChunk` frames to 512 KiB, throttling `syncProgress()`, eliminating quadratic buffer copies, and single-decoding Base64 in `native-host`, Firefox still consumes **1600 ms CPU (~201% of one core)** and `native-host` consumes **230 ms CPU (~29% of one core)**—roughly 4× higher than the `< 50%` Firefox CPU target.

Isolating the pipeline stages proves why browser-side optimizations cannot reach the target alone:
- **Raw `fetch()` + `ReadableStream` in Firefox** (zero extension logic, zero IPC) already consumes **890 ms CPU (254% of one core)** for 96 MiB due to Necko HTTP + `PHttpChannel` IPC into the WebExtension process.
- **Native Messaging `writeChunk` IPC** (`port.postMessage` + `JSON.stringify` + Base64 + `JSON.parse` + decode) adds **~600 ms** in Firefox and **~220 ms** in `native-host`.
- **Direct Node HTTP → disk** on the identical 96 MiB workload takes **110 ms CPU (31.6% of one core)** in `0.348 s`—leaving Firefox at ~10–30 ms for control and progress UI (**~1/13th** of current combined CPU).

## What Changes

- **Host-side HTTP(S) range downloader (`native-host`)**: Add HTTP/HTTPS range transfer support to the existing `native-host` companion (`startHostDownload`, `pauseHostDownload`, `getHostDownloadStatus` / push progress events) that streams response sockets directly into the open `.part` `FileHandle` without Base64 or Native Messaging payload framing.
- **Firefox control-plane & header forwarding (`src/background/`)**: Keep the initial request in Firefox (`MultithreadedTask`) to resolve redirects, `finalURL`, `totalSize`, `Accept-Ranges`, `Content-Disposition`, and capture exact request headers (`Cookie`, `User-Agent`, `Referer`, `Authorization`) via `webRequest.onBeforeSendHeaders` (and optionally `browser.cookies`). Hand off eligible range transfers to `native-host`.
- **Automatic Firefox fallback**: Keep the existing `Connection` (`StreamsConnection` / `StreamFilterConnection`) + `writeFrame()` pipeline as an automatic fallback for non-HTTP(S) URLs, `StreamFilter` site handlers, small/unknown-size files, or any host-side auth (`401`/`403`/`429`), TLS, proxy, or connection failure before bytes are committed.

## Capabilities

### New Capabilities

<!-- None; this change extends the existing direct-file-storage capability. -->

### Modified Capabilities

- `direct-file-storage`: Extend the direct-storage transfer architecture to allow `native-host` to execute HTTP(S) range transfers directly to `.part` files when eligible, with transparent fallback to Firefox-driven transfers.

## Impact

- Native host: `native-host/host.mjs`, `native-host/lib/protocol.mjs`, `native-host/lib/fs-ops.mjs`, and new `native-host/lib/downloader.mjs`
- Extension background: `src/background/multithreaded-task.ts`, `src/background/connection.ts`, `src/background/native-host-client.ts`, `src/background/direct-chunk-storage.ts`
- Tests: unit/integration/perf tests under `tests/unit/`, `tests/integration/`, and `tests/perf/`
