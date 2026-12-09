# Proposal

## Why

The Options page exposes several power-user controls in the same settings surface as common defaults, including exact-host queue overrides and detailed filename-template configuration. This proposal reduces first-view complexity through progressive disclosure while preserving every setting and its current behavior; P3 is provisional because the audit has no user-usage or usability evidence.

## What Changes

- Keep the global simultaneous-download limit and common filename preset easy to find.
- Group exact-host queue overrides and less-common filename-template controls under clearly named, collapsed-by-default advanced sections.
- Preserve all current values, defaults, validation, and runtime effects; this is a presentation change, not removal or renaming of settings.
- Confirm the grouping through a lightweight usability review before applying it; retain the current layout if users cannot discover the advanced controls.

## Capabilities

### New Capabilities

- `options-organization`: Progressive disclosure of advanced queue-limit and filename-template controls while preserving discoverability and setting behavior.

### Modified Capabilities

None.

## Impact

Targets `src/options/options.pug`, `src/options/options.styl`, `src/options/options.ts`, localization strings under `src/_locales/`, and relevant Options tests. No changes to queue scheduling, filename resolution, task-dialog behavior, or persisted settings are intended.
