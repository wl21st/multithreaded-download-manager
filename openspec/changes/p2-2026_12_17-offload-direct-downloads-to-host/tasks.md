# Tasks

## 1. Protocol & Native Host Downloader

- [ ] 1.1 Define protocol commands/events (`startHostDownload`, `pauseHostDownload`, `getHostDownloadStatus` or push `hostDownloadProgress` / `hostDownloadComplete` / `hostDownloadFallback`) in `native-host/lib/protocol.mjs` and `native-host/host.mjs`.
- [ ] 1.2 Implement `native-host/lib/downloader.mjs` using Node `http`/`https` with `keepAlive` agent, range splitting, dynamic thread management, 512 KiB write coalescing, `206`/size validation, retry/timeout handling, and periodic `checkpoint` calls.
- [ ] 1.3 Handle pause/abort/cleanup and `host.mjs` `shutdown()` cleanly so active sockets are aborted, in-flight disk writes drain, and `committedRanges` are checkpointed before resolving or closing handles.

## 2. Extension Control Plane & Fallback

- [ ] 2.1 Capture outgoing request headers (`Cookie`, `User-Agent`, `Referer`, `Authorization`) from `webRequest.onBeforeSendHeaders` in `src/background/connection.ts` for the initial connection.
- [ ] 2.2 Add offload eligibility check and host-transfer lifecycle to `src/background/multithreaded-task.ts` and `src/background/native-host-client.ts`, including clean detachment of `initialConnection` and throttled UI progress updates (`<= 4/s`) with `TaskProgressItems`.
- [ ] 2.3 Implement automatic fallback to `StreamsConnection` / `StreamFilterConnection` when `native-host` reports `HOST_OFFLOAD_FALLBACK`.

## 3. Tests & Performance Verification

- [ ] 3.1 Add unit/integration tests for cookie/header forwarding, pause/resume across host offload, and automatic fallback on `403`/TLS/network errors.
- [ ] 3.2 Run `tests/perf/firefox-direct-pipeline.py` and verify Firefox CPU `< 20%` and `native-host` CPU `< 35%` (combined `< 1/4` of prior `1830 ms` baseline) with full byte-for-byte integrity.
