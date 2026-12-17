# Design

## Context & Baseline Measurements

Measured on macOS (Firefox 162.0.1, 3 tasks × 32 MiB × 4 connections, 32 KiB server chunks):

| Pipeline Mode | Wall Time | Firefox CPU | Host CPU | Total CPU |
| :--- | ---: | ---: | ---: | ---: |
| Current `Streams` + Native Messaging | `0.843 s` | `1630 ms` (`193%`) | `220 ms` (`26%`) | `1850 ms` |
| `writeChunk` IPC stubbed (`no_ipc`) | `0.414 s` | `1030 ms` (`249%`) | `10 ms` | `1040 ms` |
| Raw `fetch()` + `reader.read()` only | `0.351 s` | `890 ms` (`254%`) | — | `890 ms` |
| Node direct HTTP → disk | `0.348 s` | ~10–30 ms (est. UI) | `110 ms` (`32%`) | `~130 ms` |

## Goals / Non-Goals

**Goals:**
- Cut combined Firefox + `native-host` CPU to **< 1/4** of current usage (Firefox **< 20%**, `native-host` **< 35%**) on multi-connection HTTP(S) direct downloads.
- Preserve all `direct-file-storage` durability, checkpointing (`.part` / `.meta.json`), resume, checksum, and publication guarantees.
- Preserve compatibility with cookie-gated, header-gated, proxy-gated, and anti-bot-protected sites via automatic Firefox fallback.

**Non-Goals:**
- Removing the Firefox `Connection` + `writeChunk` pipeline (it remains essential as the fallback data plane).
- Rewriting Firefox proxy/PAC/client-cert resolution inside `native-host`; tasks requiring browser-only network stacks should fall back to Firefox.

## Decisions

### Decision 1: Firefox initial probe + header capture, host-side range handoff
1. `MultithreadedTask` opens `initialConnection` in Firefox as today.
2. `webRequest.onBeforeSendHeaders` captures the exact outgoing `Cookie`, `User-Agent`, `Referer`, and `Authorization` headers on the final request URL.
3. Once `conn.info` resolves, if the task is eligible for host offload:
   - Scheme is `http:` or `https:`
   - `info.acceptRanges === true` and `info.totalSize !== undefined`
   - `info.totalSize >= HOST_OFFLOAD_MIN_BYTES` (e.g. `512 KiB`, so tiny files just finish on `initialConnection`)
   - No `StreamFilter`-requiring site handler is active
   Firefox detaches `initialConnection` cleanly (without triggering `onConnectionComplete` retry/completion handling), drains any already-buffered initial prefix into `writeFrame`, and calls `startHostDownload` on `native-host` with `{ taskUuid, url: info.finalURL, headers, totalSize, committedRanges, maxThreads, minChunkSize, maxRetries, connectionTimeout, transferTimeout }`.

### Decision 2: Host-side scheduler & direct disk writes in `native-host/lib/downloader.mjs`
- `native-host` manages the per-range `http`/`https` requests, dynamic thread splitting, `connectionTimeout`/`transferTimeout`, retries, and `maxThreads` within the existing `session` opened by `openTask`.
- Range responses MUST validate HTTP `206 Partial Content` (and matching `Content-Range` total size / `ETag` if known); a `200 OK` or mismatched size on a range request triggers `HOST_OFFLOAD_FALLBACK` (or falls back cleanly before committing).
- Each socket buffers small incoming chunks up to `512 KiB` (or stream end) and writes directly to `session.handle.write(...)`, recording `session.uncommittedRanges` and triggering periodic `checkpoint` durability on the existing `4 MiB` / `2s` cadence.
- Progress is reported to Firefox at most every `250 ms` (via unsolicited Native Messaging event frames or lightweight `getHostDownloadStatus` polling) with `{ items, currentSize, currentThreads, currentWarnings }` matching `TaskProgressItems` so `MultithreadedTask` can render segmented progress bars, `averageSpeed`, and thread counts in the panel UI.
- On `host.mjs` `shutdown()` (e.g., Firefox exit or stdin EOF), `native-host` aborts active download sockets, drains in-flight disk writes, and runs `checkpoint()` before closing file handles.

### Decision 3: Safe automatic fallback to Firefox `Connection`
- Before `native-host` commits any range bytes (or if `startHostDownload` fails on the first probe/range with `401`, `403`, `429`, `ECONNREFUSED`, TLS/cert error, or unexpected `totalSize`/`ETag` mismatch), `native-host` reports a `HOST_OFFLOAD_FALLBACK` status.
- `MultithreadedTask` seamlessly switches that task to the existing Firefox `Connection` + `DirectFileChunkStorage.writeFrame()` path without failing the download or losing already-checkpointed ranges.
- Optionally, a per-task or per-host negative cache (in memory) avoids retrying host offload on a domain that already triggered fallback during the session.

### Decision 4: Cookie & redirect handling
- If `native-host` receives a `3xx` redirect on a range request, it checks `Location` (http/https only) and forwards safe headers only on same-origin redirects; cross-origin redirects requiring different cookies trigger `HOST_OFFLOAD_FALLBACK` so Firefox's cookie jar handles them safely.
- Optional enhancement: request the `cookies` permission in `manifest.cson` (or rely strictly on `webRequest.onBeforeSendHeaders` with zero new permissions) to also capture `Cookie` headers if needed for container tabs (`cookieStoreId`).

## Risks / Trade-offs

- **Anti-bot / TLS fingerprinting**: Sites like Cloudflare may reject Node's TLS ClientHello with `403`. Mitigated by automatic fallback to Firefox `Connection` before failing.
- **Browser proxy / VPN / SOCKS**: Firefox-specific proxy settings are not inherited by Node `http`/`https`. Mitigated by automatic fallback on connection failure (or checking `browser.proxy.settings` if needed).
- **Pause / Cancel / Resume parity**: Pausing in Firefox must send `pauseHostDownload` so `native-host` aborts sockets, awaits in-flight disk writes, and runs `checkpoint()` before releasing the queue lease.
