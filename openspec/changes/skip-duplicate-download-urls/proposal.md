# Proposal

## Why

Submitting a URL again can create another task and repeat the transfer even when the manager already has that URL. Different URLs can legitimately produce the same filename, and the native helper's current collision suffix format is ` (1)`.

## What Changes

- Skip a submitted URL when an existing task already has it, including paused, queued, active, failed, and completed tasks. Continue accepting the other URLs in the same submission.
- Report skipped duplicates in a single Firefox notification per submission.
- When native finalization finds a filename already occupied in the destination directory, use the first available numbered name such as `report_001.pdf` or `report_002.pdf` and preserve the existing file.

## Capabilities

### New Capabilities

- `download-url-admission` — Recognize URLs already in the manager, skip duplicate submissions, and report the result.

### Modified Capabilities

- `download-destination` — Define the collision suffix and how native finalization picks an available filename.

## Impact

The task creation paths used by dialogs, webpage actions, download monitoring, and Firefox imports will share the URL check. The native helper's final filename formatter will provide the suffix. Legacy exports will continue to use Firefox's collision handling.
