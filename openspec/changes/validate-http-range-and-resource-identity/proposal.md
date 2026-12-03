# Proposal

## Why

The connection layer accepts successful responses based on their length without checking `Content-Range`, and stores no representation validator across requests. A focused mocked-response probe accepted bytes for the wrong offset when the response length matched; changed resources can also be mixed during parallel or resumed downloads.

## What Changes

- Validate partial status, requested offset, declared range boundaries, total size, and actual byte counts before accepting data.
- Request finite ranges where the current chunk boundary is known and abort/reconcile safely when boundaries change dynamically.
- Persist a usable representation validator and use conditional requests; never append a full `200` response to an existing partial file.
- Use a conservative single-request, non-resumable path when safe cross-request identity cannot be established.
- Reject incompatible content encoding, malformed ranges, and identity changes with explicit recovery choices.
- Out of scope: new hash algorithms, replacing the HTTP transport, and throughput tuning.

## Capabilities

### New Capabilities

- `http-download-integrity`: Range validation, representation identity, and safe fallback/restart behavior.

### Modified Capabilities

None. The initialized project has no existing capability specs.

## Impact

Priority P1. Targets `src/background/connection.ts:78-107`, `src/background/multithreaded-task.ts:308-332`, task metadata, and both storage backends' write boundaries. The existing expected-length check catches many ignored-range cases, but cannot establish offset or identity correctness.

This is independent of storage placement and must be release-gated before presenting direct-disk multiconnection downloads as robust. Standards reference: [RFC 9110, range requests and If-Range](https://www.rfc-editor.org/rfc/rfc9110.html#name-range-requests).
