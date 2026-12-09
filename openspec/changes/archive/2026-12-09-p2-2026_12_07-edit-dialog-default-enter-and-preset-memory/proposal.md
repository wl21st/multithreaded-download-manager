# Proposal

## Why

In the Edit Task dialog (`dialog/edit.html`), pressing `Enter` does not trigger the **Download** (or **OK**) button when the dialog opens unfocused or after picking from a `<select>` control, forcing users to use the mouse. In addition, the dialog does not resolve candidate templates locally or surface human-readable filename suggestions, leaving users with either blank template inputs or opaque Monitor filenames (such as `download.zip` or random hashes) instead of automatically selecting the best human-readable option with quick one-click override.

## What Changes

- Make the primary submit button (**Download** for new/monitored tasks, **OK** when editing an editable existing task) the active default action on `Enter` across `dialog/edit.html`, including on initial open and while focus is on `<select>` controls, while preserving native `Enter` behavior on focused secondary buttons, links, `<summary>`, and `<textarea>` elements, and disabling submission in `.readonly` mode.
- Visually distinguish the active submit button as the default action in both light and dark themes when not `.readonly`.
- Pass `substituteFilename` (when available from `Content-Disposition`) from `src/background/monitor.ts` when opening `dialog/edit.html` so the dialog can resolve filename templates locally using `resolveFilenameTemplateString()` and `sanitizeFilenamePath()`.
- Add a **Top 5 Suggested Filenames** `<select>` combo to `dialog/edit.html` that evaluates resolved candidates across predefined presets (plus any Monitor pre-filled filename and remembered preset), deduplicates identical outputs, ranks them by a human-entropy/readability score, and always defaults to the highest-scoring Top 5 suggestion on open for new/monitored tasks (keeping stored `filenameTemplate` intact when editing existing tasks by `?id=`).
- Keep the preset selector (`filename-preset-select`) synced with the active template and persist the user's chosen preset in dialog-scoped `localStorage` (without mutating global `S.filenameTemplate`) so it remains available in the candidate pool/tie-breaking and can be overridden anytime via the Top 5 suggestion combo, preset selector, or text input.

## Capabilities

### New Capabilities
- `edit-task-dialog`: Default `Enter`-key submission behavior, primary-button visual emphasis, Top 5 human-entropy filename suggestion combo with local template resolution, and dialog-scoped preset persistence in `dialog/edit.html`.

### Modified Capabilities
<!-- None in openspec/specs/. -->

## Impact

- Targets `src/dialog/edit.ts`, `src/dialog/task-form.pug`, `src/dialog/task-form.ts`, `src/dialog/task-form.styl`, `src/common/theme/dark.styl`, `src/background/monitor.ts`, localization strings under `src/_locales/` (if new suggestion label/placeholder keys are added), and unit tests under `tests/unit/`.
- Keeps `src/dialog/create.ts` (`create.html`) and global `S.filenameTemplate` in `src/common/settings.ts` intact without altering one-click or batch URL-provider defaults.
