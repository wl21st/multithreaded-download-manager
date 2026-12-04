# Proposal

## Why

Firefox supports MV2 and MV3. A temporary event-page build reproduced startup failures from inline menu click handlers on Firefox 161.0.1, and background wake-up behavior must be verified before changing the shipping manifest.

## What Changes

- Prepare stable menu IDs and top-level event listeners for Firefox event-page startup and wake-up.
- Add a Firefox MV3 test build with the modern toolbar action API and the host and response-filter permissions required by its supported features.
- Adopt MV3 for shipping only after browser tests show equivalent UI entry points, interception, resume, and save across background unload and restart.
- Consume the existing download changes for transfer state, checkpointing, and finalization. Browser API cleanup and permission policy are covered by their respective changes.

## Capabilities

### New Capabilities

- `firefox-event-page` covers browser event startup, menu routing, and MV3 release readiness.

### Modified Capabilities

None.

## Impact

Firefox manifest generation, toolbar and menu wiring, browser event registration, and compatibility checks. Firefox uses a non-persistent background document for MV3.
