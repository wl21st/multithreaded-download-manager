# Tasks

## 1. Carry action intent through selected-links dialogs

- [x] 1.1 Add validated per-dialog submission mode and source-tab parameters in `src/dialog/create.ts`; initialize them before provider activation and verify with focused tests that focus changes retain the invoking tab, a missing source reports an error, and invalid mode values cannot select arbitrary behavior.
- [x] 1.2 Add per-form paused primary submission in `src/dialog/task-form.ts` and its template as needed; verify button click and Enter produce `state: 'paused'`, ordinary forms retain normal Download and optional Add paused behavior, and concurrently open forms do not affect each other's mode.
- [x] 1.3 Add focused dialog regressions for selection review, empty picked lists, cancellation, and hidden `showAddPaused`; verify no task is created before valid submission and paused mode remains usable with the setting off. Document the invocation parameters and their defaults beside their parsing code.

## 2. Add the webpage submenu and explicit actions

- [x] 2.1 Replace the old webpage entry in `src/background/init.ts` with a stable parent, four actions, and separator; add required English fallback labels and verify registration tests cover order, parent IDs, original contexts, document scope, and the visibility toggle without duplicate entries.
- [x] 2.2 Route Download now, Add paused, and Download options through the existing task/dialog paths with owned asynchronous outcomes; verify both values of the legacy action preference, valid link/referrer handoff, unsupported protocols, and normal simultaneous-task queueing with controlled handler tests.
- [x] 2.3 Route selection invocations to the existing picker with explicit mode and source tab, preserving selection precedence over a clicked link; verify paused and normal modes and that arbitrary selected text does not become a newly parsed URL list.
- [x] 2.4 Wire Open manager to existing tab activation; verify an available manager tab is reused, a closed manager opens in a tab, and neither path calls task creation.
- [x] 2.5 Verify paused menu creation against task initialization and scheduling with a connection-creation spy and persisted-state reload; demonstrate zero task download requests before explicit Start, continued pause when capacity becomes free, and normal start/queue behavior afterward. Keep the regression test independent of implementation field names where practical.

## 3. Clarify settings and user-facing behavior

- [x] 3.1 Update `src/options/options.pug` and messages so the visibility checkbox controls the submenu and explanatory text replaces the obsolete direct-versus-options selector presentation; verify stored preference data is preserved and the ordinary Show add paused setting still controls unrelated dialogs.
- [x] 3.2 Check localization fallback and generated message typings for all new labels; regenerate with the normal build and verify default and non-English locales show usable labels. Add a concise README usage note describing explicit menu actions and selection review, and verify it matches the implemented flow.

## 4. Integration validation

- [x] 4.1 Run the focused menu/dialog/task regressions, TypeScript checking, and extension build; record exact commands and results, checking compiler output and generated menu/dialog assets directly because `build.js` currently does not propagate every child-process failure reliably.
- [x] 4.2 Load the built extension in Firefox and verify native submenu appearance and keyboard access, valid links and selections, both legacy preference values, toggle changes, extension reload, options cancellation, and Open manager. Record browser version and observations; retain an explicit pending check if a browser environment is unavailable.
- [x] 4.3 In Firefox, observe requests for a controlled download URL: verify direct and selected-link Add paused issue no download requests before Start, remain paused after browser restart, and start or queue correctly afterward; also verify an ordinary creation dialog still behaves normally. Report browser evidence separately from mocked tests.
- [x] 4.4 Run `openspec validate add-webpage-download-submenu --strict`, inspect the final diff for scope and whitespace errors, and verify only this feature's intended implementation, tests, documentation, and change artifacts are included.
