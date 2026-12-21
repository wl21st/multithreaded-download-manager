# Tasks

## 1. Pure Selection and State-Filter Helpers

- [x] 1.1 Extend `src/panel/panel-filter.ts` with `TaskStateFilter` (`'all' | 'active' | 'paused' | 'completed' | 'failed'`) and `matchesTaskState` / combined `matchesTaskFilter` (delegating `'active'` to `DownloadState.isProgressing`), and verify with updated unit tests in `tests/unit/panel-filter.test.ts`.
- [x] 1.2 Add `src/panel/panel-selection.ts` with pure helpers for selection bar action eligibility (`canStart`, `canPause`, `canRemove`) and context-menu target resolution (multi-selection vs single task), and verify with unit tests in `tests/unit/panel-selection.test.ts`.

## 2. Localization and Panel Markup / Styles

- [x] 2.1 Add i18n messages for selection count, clear selection, and state filter chips (`All`, `Active`, `Paused`, `Completed`, `Failed`) to `src/_locales/en/messages.cson` and `src/_locales/zh_CN/messages.cson`, and verify `tests/unit/monitor-and-locales.test.ts` passes.
- [x] 2.2 Update `src/panel/panel.pug`, `src/panel/panel.styl`, and `src/common/theme/dark.styl` to remove the permanent `.selection-tool` bare-icon buttons from `#toolbar`, add `#selection-bar` (count, labeled `Start` / `Pause` / `Remove` / `Search filename`, clear-selection button), and add the 5-chip `#task-state-filter` row with responsive wrapping in light and dark themes; verify the build compiles cleanly with `npm run build`.

## 3. Panel Behavior Integration

- [x] 3.1 Wire `#task-state-filter` chips into `src/panel/panel.ts` so state and keyword filters combine with logical AND across initial render, task creation, `filename`/`url`/`state` updates, auto-deselection of hidden tasks, `#select-all`, `Shift+Click`, `#clear-completed-tasks`, and `#clear-failed-tasks`; verify with `npm run typecheck`.
- [x] 3.2 Wire `#selection-bar` visibility, selected count, eligibility-aware disabled states, clear-selection button, and `Ctrl/Cmd+A` / `Escape` keyboard shortcuts (respecting editable inputs, `#task-filter-input`, `#task-filter-history`, and `#edit-task-modal`) in `src/panel/panel.ts`; verify manually or with panel unit tests that guards prevent hijacking text inputs.
- [x] 3.3 Update `browser.menus` visibility and `onClicked` handling in `src/panel/panel.ts` to use the selection-aware target resolver from `src/panel/panel-selection.ts`, applying actions to all eligible selected tasks with single batch confirmation prompts (`remove`, `stop`, `reset`) when right-clicking inside a multi-selection; verify with `npm run check`.

## 4. Verification

- [x] 4.1 Run `npm run check` (typecheck, lint, build, and unit tests) and verify all checks pass with zero new errors.
- [x] 4.2 Verify in Firefox (or panel UI smoke test): contextual `#selection-bar` appears/hides with accurate count and eligibility states, `#task-state-filter` combines with keyword search, `Ctrl/Cmd+A` and `Escape` work outside inputs, and right-clicking inside a multi-selection acts on all eligible selected tasks.

## Workflow follow-up

- Sync and archive this change alongside or after `p2-2026-12-18-improve-download-panel-ui` so `openspec/specs/download-panel-ui/spec.md` consolidates both sets of requirements.
