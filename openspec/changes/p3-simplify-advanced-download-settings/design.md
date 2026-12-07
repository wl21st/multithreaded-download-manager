# Design

## Context

See `proposal.md` and `specs/options-organization/spec.md`. `src/options/options.pug` currently renders the filename preset, editable pattern, missing-title mode, preview, global queue limit, and host overrides in the same visible settings groups. `src/options/options.ts` binds inputs by stable element IDs and `data-key` attributes.

## Goals / Non-Goals

**Goals:** Reduce the amount of advanced configuration shown initially; preserve existing control IDs, setting keys, validation, and behavior; use semantic, accessible disclosure controls.

**Non-Goals:** Remove settings, change defaults or stored values, redesign task-dialog filename controls, or alter scheduling and filename resolution.

## Decisions

- Use native `<details>` / `<summary>` disclosures for advanced host-specific queue rules and detailed filename-template editing. Native disclosure provides keyboard interaction and expanded-state semantics without custom state code.
- Keep the global simultaneous-task limit, common filename preset, and live preview visible. Put per-host rules, editable template syntax, missing-title mode, and explanatory placeholder text behind the relevant disclosure.
- Preserve the existing IDs and data attributes so `options.ts` bindings continue to find the same controls after relocation. Add localized summary labels and short descriptions.
- Do not persist disclosure state in extension settings in this change; sections start collapsed, and this avoids introducing a new setting solely for presentation.

## Risks / Trade-offs

- [Advanced controls become harder to discover] → Use explicit labels and concise descriptions; validate the layout with a usability review before implementation is considered complete.
- [Moving form elements could affect CSS or initialization] → Keep IDs and attributes unchanged and add UI tests for loading, editing, validation, and saving controls while disclosures are open.

## Migration Plan

No data migration is required. Existing settings remain in place. Reverting the markup and styles restores the former presentation without changing user data.
