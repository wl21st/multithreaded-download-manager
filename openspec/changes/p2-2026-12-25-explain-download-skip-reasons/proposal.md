# Explain download skips and let users decide

## Why

“Duplicate URL” does not tell the user whether a task is paused, another submission is being checked, or the URL was downloaded before. More than one of these can be true at once. The user needs those facts to decide whether to leave the URL skipped or proceed.

## What Changes

- Ordinary admission still blocks duplicates by default. A skip result lists all distinct matching reasons available to that attempt, including all matching retained-task states and blocking history statuses. No single reason is picked as the winner.
- Dialogs keep skipped entries visible and offer one **Download anyway** action per entry. It retries only that entry, keeps its original options and batch position, and explicitly bypasses every duplicate check for that attempt. The existing **Ignore download history** option remains history-only.
- Firefox notifications and direct webpage feedback explain the actual reasons. Direct actions do not automatically open a dialog; their feedback tells users how to review the skipped URL and proceed.
- Edit conflicts show the same reasons and let the user explicitly apply just that edit. Other failures retain their existing handling.

Out of scope: changing URL comparison rules, discovering new duplicates after redirects, persistent override preferences, and changing which gestures open dialogs or submit directly.

## Capabilities

- `download-url-admission`: default duplicate protection, reason lists, grouped notifications, and explicit per-entry overrides.
- `webpage-download-menu`: reason-specific feedback for direct webpage submissions using the existing shortcut behavior.
