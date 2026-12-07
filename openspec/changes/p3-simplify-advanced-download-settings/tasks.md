# Tasks

## 1. Reorganize Options controls

- [ ] 1.1 Add native collapsed disclosures for per-host queue overrides and advanced filename-template controls while keeping global limit, common preset, and preview visible; verify markup retains existing element IDs and settings attributes.
- [ ] 1.2 Add localized disclosure labels and concise help text, then verify all supported locale files parse and the controls have clear accessible names.
- [ ] 1.3 Update or add Options tests for loading, editing, validation, and saving controls inside collapsed and expanded sections; verify existing queue-limit and filename-template tests pass.

## 2. Verify usability and compatibility

- [ ] 2.1 Run keyboard-only and screen-reader-state checks for both disclosures; verify focus and expanded/collapsed state are exposed and advanced controls are findable.
- [ ] 2.2 Run `npm run check` and verify saved settings and runtime behavior remain unchanged across the UI reorganization.
