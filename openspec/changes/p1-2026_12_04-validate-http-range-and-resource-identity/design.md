# Design

## Context

`Connection` parses length and range support, while `MultithreadedTask` builds offset requests and passes data to either storage backend. Direct-file checkpoints can prove local coverage but currently carry no identity for the HTTP representation.

## Goals / Non-Goals

Validate HTTP responses and content identity at the byte-admission boundary. Keep the existing storage, backpressure, and task lifecycle interfaces responsible for their existing duties.

## Decisions

1. Represent a request with its start and optional inclusive end. Use finite ranges for known chunk boundaries. Validate a single `206`, `Content-Range`, complete length, selected bounds, and applicable `Content-Length` before admitting bytes. Verify actual byte count while reading and at EOF. Treat overlaps from an outdated split or a full response to an offset request as failed admissions.
2. Initially support a strong ETag as the usable validator. Persist it with effective resource identity, total length, and encoding before bytes become eligible for reuse across responses. Send it in `If-Range` and reject a conflicting returned validator, effective resource, or encoding. Keep validator comparison scoped to the requested representation. Verify identity encoding where stored byte offsets require it.
3. When a new task lacks a suitable validator, continue in a single-response mode if the initial response allows it. A paused legacy or direct task with stored bytes and no usable validator offers restart while retaining the current partial data. Keep any existing finalization-only retry available when no additional payload is needed.
4. Extend the local range-server and browser test fixtures to model correct and mismatched responses. Run the checks against the existing streams path and the response-filter path if it is shipped. Share response validation across backends.

## Risks / Trade-offs

- Servers supplying only weak tags or no tags use fewer connections → preserve single-response download behavior and report restart requirements clearly.
- Mid-transfer truncation can expose incomplete data → retain only verified ranges for retry and keep finalization gated on complete coverage.

## Reference

[RFC 9110 range requests and If-Range](https://www.rfc-editor.org/rfc/rfc9110.html#name-range-requests)
