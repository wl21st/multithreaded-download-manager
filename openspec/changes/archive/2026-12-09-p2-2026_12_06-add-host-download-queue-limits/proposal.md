# Proposal

## Why

The download manager has one global concurrency setting, so multiple files from a single host can occupy every available slot. A per-host limit lets users control how many downloads they run against a particular host while the queue continues serving other hosts.

## What Changes

- Reuse the global simultaneous-download setting with a default of 10. Let users add positive integer overrides for exact hostnames. Hosts without an override inherit the current global value, and every active download counts toward the global total.
- Extract task admission into one queue that starts the oldest eligible task automatically as capacity becomes available. A full host can delay its own tasks while other hosts continue.
- **BREAKING** A missing or previously blank global limit now resolves to 10. Both limits count a task from admission through saving, including asynchronous startup. A successful task releases capacity when it reaches `Completed`.
- Recheck the queue after pause, cancellation, terminal failure, or a limit change. Let active downloads finish when a limit is lowered.

## Capabilities

### New Capabilities

- `download-task-queue` covers per-host and global task limits, admission order, slot lifetime, and recovery.

### Modified Capabilities

## Impact

The change affects background task start and finalization, persisted task metadata, download options, and scheduler tests. Task creation and URL deduplication remain upstream of scheduling. Per-task thread settings and the shared URL-pattern connection-budget proposal govern HTTP requests independently of task admission.
