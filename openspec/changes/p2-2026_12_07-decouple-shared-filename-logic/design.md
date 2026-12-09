# Design

## Context

See `proposal.md`. `src/common/filename-template.ts` uses `sanitizeFilenamePath` and `FilenameOS` from `src/background/filename.ts`; the latter also owns Firefox export error handling and fallback behavior. `src/common/filename-unicode.ts` is already a neutral shared utility. The dialog and panel each request edit context from the background and contain fallback loading for settings, platform, and filename encoding; the panel additionally caches and invalidates that context.

## Goals / Non-Goals

**Goals:** Remove the shared-to-background dependency while retaining exact filename behavior; centralize only the truly shared edit-context loading policy.

**Non-Goals:** Change filename sanitization rules, platform-specific export behavior, settings defaults, task form behavior, or panel cache invalidation and dialog-only monitor behavior.

## Decisions

- Move `FilenameOS` and the shared sanitization implementation used by template previews/suggestions into a neutral `common` filename utility. Keep Firefox-download rejection diagnostics, fallback naming, and other export-specific behavior in `background/filename.ts`. Re-export or update imports as needed to avoid unnecessary call-site churn.
- Preserve sanitization logic byte-for-byte initially, then verify with existing and focused equivalence tests. Do not combine the move with policy cleanup.
- Extract a shared edit-context loader for the settings/platform/fallback-encoding fallback path. Keep task-specific lookup in the standalone dialog, and keep the panel's preload cache, storage-change invalidation, and in-panel initialization local to `panel/edit-modal.ts`.
- Avoid introducing a generic dependency-injection framework. A small typed helper in a neutral module is enough; background RPC access remains behind the existing `backgroundRemote` and `remoteSettings` interfaces.

## Risks / Trade-offs

- [Moving sanitizer code changes the layer that owns Firefox export limits] → Document that this is a shared policy needed by both previews and export; do not change budgets or platform handling in the same refactor.
- [The two entry points have different fallback settings and cache lifetimes] → Share only the common context resolution and verify both standalone-dialog and panel-modal paths independently.
- [Import cleanup accidentally changes runtime module evaluation] → Run typecheck and focused filename/dialog tests, and inspect the resulting module graph for removal of the common-to-background edge.

## Migration Plan

No migration is required. This changes module ownership and imports only; keep all persisted data and user-visible behavior unchanged. The prior implementations can be restored by reverting the refactor if equivalence tests fail.
