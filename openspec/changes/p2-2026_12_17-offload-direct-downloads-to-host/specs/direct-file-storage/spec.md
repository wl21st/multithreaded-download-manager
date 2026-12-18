# Spec Delta

## ADDED Requirements

### Requirement: Host-side HTTP(S) range transfer offload
For eligible `http:` and `https:` downloads (`acceptRanges: true`, known `totalSize` above the offload threshold), `DirectFileChunkStorage` and `native-host` MAY execute multi-connection range transfers directly inside `native-host` after Firefox resolves the initial URL, metadata, and request headers (`Cookie`, `User-Agent`, `Referer`, `Authorization`).

#### Scenario: Eligible multi-connection HTTP(S) download
- **WHEN** Firefox resolves `finalURL`, `totalSize`, and `acceptRanges: true` for an eligible HTTP(S) download
- **THEN** `native-host` streams range responses directly into the `.part` file handle without Base64 encoding or sending chunk payloads over Native Messaging
- **AND** `native-host` preserves the existing `checkpoint` durability cadence and reports throttled progress (`<= 4` updates/sec) to the extension

### Requirement: Automatic fallback to browser-driven transfer
If `native-host` cannot establish or authorize range transfers (e.g., `401`/`403`/`429`, TLS/proxy error, or cross-origin cookie redirect), the task MUST fall back automatically to the Firefox `Connection` + `writeFrame` transfer pipeline without surfacing a failure to the user.

#### Scenario: Host request blocked by anti-bot or browser-only proxy
- **WHEN** `native-host` encounters an auth, TLS, or network error on initial range requests before completing
- **THEN** `native-host` aborts the host-side transfer and signals fallback
- **AND** `MultithreadedTask` resumes the remaining byte ranges using Firefox `Connection` readers
