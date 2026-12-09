# Design

## Context

`src/background/init.ts` creates menus with inline handlers and reads the MV2 action manifest key. The download monitor and import listener registrations currently depend on asynchronous settings callbacks. The extension already uses a document-based background and runtime messaging.

## Goals / Non-Goals

Prepare the Firefox manifest and browser event wiring. Existing download changes own requests, storage, export settlement, and transfer recovery.

## Decisions

1. Introduce stable menu IDs, one top-level dispatch listener for background-owned menu commands, and idempotent menu reconciliation on install, upgrade, and relevant settings changes. Preserve local panel menu handling. This addresses the error thrown by inline handlers in an event page.
2. Register wake-up browser listeners synchronously. Await settings inside the event handler and apply settings to its work. Where interception needs an asynchronous blocking response, preserve Firefox's promise-based response semantics and release the original request when the feature is disabled or lacks access.
3. Use Firefox's non-persistent background document and a test-only MV3 target. Migrate toolbar manifest and runtime keys and menu contexts, remove obsolete browser-style fields, and map the permission decisions from the compliance change onto MV3 keys. Retain `webRequestBlocking` for justified Firefox features and add `webRequestFilterResponse` if the shipped backend requires it. Firefox's background document continues to supply DOM APIs.
4. Release the MV3 target after the existing download work passes tests for idle unload, interrupted transfer, completion, and full browser restart. Use a temporary non-persistent MV2 build to isolate event-page regressions during preparation.

## Risks / Trade-offs

- Global monitoring may wake the event page more than necessary → limit candidate events by type and URL and verify the disabled path.
- Primary actions may behave differently after idle unload → test from real menu clicks with no background inspector or extension view keeping the page alive.

## Migration Plan

Keep the existing shipping manifest while developing and verifying the candidate. Preserve the add-on identity for updates under the release compliance decision. Move the verified candidate to the shipping build only after all release checks pass.
