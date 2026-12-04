# Proposal

## Why

The engine stores the complete payload in IndexedDB before Firefox writes the destination file, so a large download can exhaust the browser-storage drive despite ample space at the destination. The user identified this as the first priority: selecting a folder must control where payload bytes are written throughout the download.

## What Changes

- Introduce a direct-to-disk backend that writes ranges into one partial file on the destination filesystem, with bounded buffers and small durable resume metadata.
- Add global destination configuration: explicitly configured absolute folder or the operating system's Downloads folder, plus an optional subfolder or absolute target path (normalizing any `..` path into a validated absolute destination). Preserve the distinction from Firefox's independently configured download folder.
- Finalize the partial file without creating another complete payload copy; verify checksums by bounded reads.
- Handle disk-full, volume removal, restart recovery, path confinement, collisions, and helper disconnection explicitly.
- **BREAKING**: New downloads use direct storage and require its filesystem integration. A missing helper must block with an actionable error rather than silently fall back to IndexedDB. Existing staged downloads require an explicit migration/resume policy.
- Preserve open/reveal/delete actions for native files without relying on Firefox download IDs.
- Out of scope: URL scheduling, general dependency upgrades, and silently relocating existing user files.

## Capabilities

### New Capabilities

- `download-destination`: Global destination selection, validation, and stable destination assignment to a download.
- `direct-file-storage`: Bounded random-access writes, durable recovery, finalization, and completed-file actions.

### Modified Capabilities

None. The initialized project has no existing capability specs.

## Impact

Priority P0. Grounded in `src/background/chunk-storage.ts` (segment buffering and `getFile()`), `src/background/multithreaded-task.ts:498` (Blob export followed by browser download), `src/util/storage.ts`, `src/common/settings.ts`, options UI, task data, and panel file actions.

A native messaging helper is the proposed filesystem integration, not an already accepted implementation choice. Runtime/language, supported platforms, installation, and legacy-task rollout require design review before application. Essential error ownership and metadata validation must be included here; the later lifecycle/contracts proposals broaden those guarantees rather than block this priority.
