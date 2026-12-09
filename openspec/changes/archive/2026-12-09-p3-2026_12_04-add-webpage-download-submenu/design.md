# Design

## Context

See `proposal.md` for motivation and `specs/webpage-download-menu/spec.md` for the behavior contract. A design is warranted because invocation intent crosses background menu dispatch, dialog initialization, and shared form submission.

- `src/background/init.ts` registers `link-context-menu` for links and selections on HTTP(S) documents. Single links either call task creation or open `/dialog/edit.html` according to `addContextMenuToLinkType`; a selection opens `/dialog/create.html?selectedLinks=1`.
- `TaskData.default()` defaults to `downloading`. `MultithreadedTask.init()` starts progressing tasks, while an initially `paused` task does not enter that startup path. The scheduler admits `queued` tasks, not paused tasks. Existing persisted paused records remain paused on reload.
- `src/dialog/task-form.ts` already supports paused creation, but only a button temporarily sets `addingPaused` during synchronous submission. `showAddPaused` hides that button by default. This is insufficient for an invocation whose primary submission must be paused.
- `src/dialog/create.ts` currently chooses the most recently accessed normal tab when loading referrers. The link provider discovers links across frames of the selected source tab and preselects anchors intersecting the page selection; it does not parse arbitrary selected text as URLs.
- The manager can already be opened or activated through `openPanelIn('tab')`. The manifest is Firefox MV2 with menu and tab permissions; no additional permissions are needed.

## Goals / Non-Goals

**Goals:** Carry one explicit action from menu invocation through task creation; reuse the existing paused state and scheduler; keep global settings independent of per-invocation choices; retain the invoking tab across dialog startup.

**Non-Goals:** Rebuild task persistence or networking, alter panel menus, snapshot all selected page content at click time, or introduce another storage backend. Existing link-discovery rules remain in effect, including their current frame and live-page behavior.

## Decisions

### 1. Use a native parent menu with stable child IDs

Keep `link-context-menu` as the parent ID and create children with `parentId`, dedicated stable IDs, and localized labels. The parent has no task-creation handler. Order the actions as agreed:

```text
Download Manager >
    Download now
    Add paused
    Download options...
    --------------------
    Open manager
```

Preserve the existing HTTP(S) document scope and link/selection contexts, with the visibility listener controlling the parent. Register the tree once and update it rather than rebuilding duplicate children on setting changes. Do not couple it to the separate manager-task context-menu refresh.

Alternative considered: shorten only the existing single action. That cannot expose both immediate download and paused creation without changing a preference before each use. A custom HTML menu would add unnecessary webpage UI and event handling.

### 2. Dispatch from explicit actions, with selection precedence

Use a narrow action union such as `download | paused | options | manager` and one routing path:

| Invocation | Result |
| --- | --- |
| Manager action | Activate/open manager tab; create no task |
| Selection plus any download action | Open the existing selected-links picker with source tab and requested submission mode |
| Valid HTTP(S) link plus download | Create from existing defaults and let normal scheduling start/queue it |
| Valid HTTP(S) link plus paused | Create from existing defaults with `state: 'paused'` applied before task initialization |
| Valid HTTP(S) link plus options | Open the existing edit/creation dialog with URL and referrer |
| Unsupported link without selection | Create no task or transfer; disable relevant actions when practical, and revalidate on click |

Handle manager access before link validation. Retain current selection precedence if click information contains both a link and selected text. Build dialog URLs with `URL`/`URLSearchParams` and validate any incoming mode against the action allowlist. Own asynchronous handler rejections; do not report successful creation before task creation resolves.

Alternative considered: create a running task and immediately pause it. Rejected because initialization can already issue requests. No new pause state or scheduler rule is necessary.

### 3. Treat paused selection submission as form intent

Carry `selectedLinks=1`, an explicit submission mode, and the invoking `sourceTabId` into `/dialog/create.html`. Read these before initial referrer/provider activation. Select the invoking tab even if another tab becomes more recently accessed. If it is unavailable, use the existing closed/inaccessible-page feedback and do not silently substitute another source.

Introduce an explicit per-form initial submission mode, defaulting to ordinary download. For a paused invocation, the primary submit button reads "Add paused", and every primary submission route, including Enter, applies `state: 'paused'`. Hide the redundant secondary Add paused button for this mode. Preserve existing optional secondary Add paused behavior for ordinary forms. Keep this mode local to the dialog; never write `showAddPaused` or any default download setting to express it.

Alternative considered: force the existing Add paused button visible. That would leave the ordinary Download button and Enter path capable of starting transfers accidentally. Encoding a temporary mode in global settings would also let concurrent dialogs affect one another.

### 4. Preserve settings data while clarifying Options

Continue storing `addContextMenuToLinkType` for compatibility and rollback, but do not let it override explicit submenu actions. In Options, replace the now-irrelevant direct-versus-options selector presentation with an explanation that the submenu offers both choices. Keep the visibility checkbox and ordinary `showAddPaused` control intact. Do not change monitoring preferences or their options dialogs.

Use English fallback messages for new labels and explanatory text; reuse existing translated Add paused where appropriate. Avoid changing the extension name just to shorten this menu. Check generated localization typings and output when implementation is built.

### 5. Reuse task creation and manager activation

Single-link actions use the existing task data defaults, URL, referring page, and network defaults. Apply the paused override last so no default or options preference replaces it. The manager action reuses `openPanelIn('tab')` rather than adding another manager surface or tab discovery mechanism.

The direct-storage and lifecycle proposals may later change initialization or persistence. Their integration point remains existing task creation; this feature does not promise a new persistence acknowledgment mechanism or bypass destination validation on explicit Start.

## Risks / Trade-offs

- A parent submenu adds one hover/keyboard step. The shorter root and predictable explicit choices are the intended trade-off; retain native keyboard interaction.
- Native menu visibility and nesting depend on Firefox behavior. Validate in an actual supported Firefox environment, including disable/re-enable and extension reload; mocks alone do not prove presentation.
- Page selection can change before the picker extracts links. Preserve current live-page discovery, pin the source tab, and report missing sources; selection snapshots are outside this change.
- Paused defaults could leak into ordinary dialogs if implemented as a shared mutable setting. Keep mode on each form instance and verify simultaneous ordinary and paused dialogs.
- Existing task creation has persistence/error-ownership limitations tracked in other proposals. Test no-request behavior and persisted reload with the existing backend without claiming this change resolves all storage failures.
- The legacy selector no longer controls webpage clicks. Explain explicit choices in Options and retain its stored value so rollback does not discard the preference.

## Migration Plan

Replace the old webpage menu entry on extension startup with the parent and children; use existing settings without a data migration. Ship dialog mode handling, menu routing, and localization together so every new entry has a matching destination. No task-record migration is required.

Rollback restores the previous menu and options selector. Existing tasks remain compatible because the change creates ordinary task records in existing states. Preserve unrelated source, settings, and proposals throughout implementation.
