# Proposal

## Why

The static architecture review found a dependency from `src/common/filename-template.ts` into `src/background/filename.ts`, creating a `common` ↔ `background` module cycle and making shared filename logic depend on a runtime-specific layer. Similar edit-context fallback loading also exists in the standalone dialog and the panel modal; separating shared policy from entry-point behavior will make future filename and edit-form changes easier to maintain.

## What Changes

- Move reusable filename sanitization and shared filename platform types into a neutral shared module so `common` no longer imports runtime code from `background`.
- Keep background-specific filename resolution and platform behavior behind the appropriate adapter or call site.
- Consolidate the common edit-context loading and fallback logic used by the dialog and panel, while leaving task lookup, panel caching/invalidation, and dialog-only port handling in their current owners.
- Preserve filename outputs, persisted settings, task edit behavior, and dialog/panel behavior. This is a pure refactor; no behavioral spec delta is appropriate (`skip_specs: true`).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. This is an implementation-only refactor; `skip_specs: true` is set in `.openspec.yaml`.

## Impact

Targets `src/common/filename-template.ts`, `src/background/filename.ts`, a neutral shared filename module, and the edit-context loading in `src/dialog/edit.ts` and `src/panel/edit-modal.ts`, with focused unit tests for filename equivalence and both edit entry points. No dependency or public API change is intended.
