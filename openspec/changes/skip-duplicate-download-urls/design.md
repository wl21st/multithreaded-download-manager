# Design

## Context

The manager restores saved tasks through `Task.create(data, id)`. New requests also reach `Task.create` through several entry points. A task is added to the in-memory list after asynchronous initialization, and its effective URL can later change when the download follows a redirect. The native helper already handles collisions while linking the completed partial to its destination and stores the actual published path for recovery. See [proposal.md](proposal.md).

## Goals / Non-Goals

Scope the URL check to new manager submissions and the suffix policy to native finalization. Reuse retained task records for duplicate detection and the existing Firefox notification API for feedback. Firefox remains responsible for choosing the final name of legacy browser exports.

## Decisions

1. **Check the URL at the shared background entry point.** Keep the restore path separate so older duplicates can load and remain usable. After startup restoration and cleanup, compare the incoming URL with retained task keys and reserve it before the first asynchronous creation step. Reservations cover tasks still initializing. Release a reservation after the task is registered or the creation attempt fails, so another submission can retry a failed creation.
2. **Persist the submitted URL separately from the effective URL.** Match a serialized HTTP(S) URL with its fragment cleared. Keep the existing effective URL for the connection and filename logic. Older records without a submitted URL use their stored URL. A deliberate edit that changes the task URL updates its matching key, while GET redirects and filename-only edits preserve it. For a monitored form submission that redirects to a GET, use the final download URL because different submissions to the same form can produce different downloads. The key's lifetime follows the task record, including removal and startup cleanup.
3. **Return a structured result and report at the submission boundary.** Distinguish created, duplicate, and failed outcomes, with the task ID for successful creation. The add dialog shows failed entries and offers to retry those entries with their original options and filename-template item numbers. Submit one localized duplicate count through `browser.notifications.create` for the whole submission. Direct webpage and monitored automatic-add actions use the same reporting path for a single URL. A notification failure should leave the creation outcomes available to the caller.
4. **Tie import cleanup to acceptance.** Manual conversion associates cleanup with each accepted source item. Automatic imports wait for the background creation result before removing the original Firefox download. The monitor's direct-add mode cancels the intercepted browser request when the manager takes ownership or skips a duplicate and lets Firefox continue when task creation fails. The monitor's explicit Firefox continuation controls keep their current behavior.
5. **Change the suffix in the existing native formatter.** Keep the unsuffixed first attempt, then format the existing numeric attempts as `_001` through `_999`. Keep extension handling, grapheme-safe truncation, the atomic no-overwrite hard link, and publication recovery. The task continues to store and display the final path returned by the helper.

## Risks / Trade-offs

- Older redirected tasks may only have their effective URL stored. Use that value for matching those records, and record the original URL going forward.
- A skipped URL has no new task row. Include the skipped count in the notification and omit submitted URL text so query strings stay out of notification surfaces.
- Concurrent finalizations can race for the same candidate. Let the filesystem decide whether the name is available at publication time, and advance only on an existing-name error.

## Migration Plan

Read the optional submitted URL from saved records and use the stored URL for existing records that lack it. Existing completed files and already-published recovery records keep the final paths stored in their own records. Native helper upgrades apply the suffix format to new publication attempts.
