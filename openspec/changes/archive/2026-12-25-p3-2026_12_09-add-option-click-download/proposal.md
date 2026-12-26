# Proposal

## Why

Starting a download from a webpage currently takes a right-click and a menu selection. An optional macOS shortcut makes the existing Download now action available in one click.

## What Changes

- Add off-by-default macOS Interface settings for plain left-click silent downloads and Option-click download options dialog.
- Send eligible link clicks to Download now with its current filename, network, destination, duplicate, and queue behavior.
- Show brief on-page feedback for accepted, duplicate, and failed submissions. Explain the conflict with Firefox’s optional Save Link gesture in Options.
- Verify the gesture, browser conflicts, feedback, and completed downloads in Firefox with Selenium.

## Capabilities

### New Capabilities

### Modified Capabilities

- `webpage-download-menu`: Add an optional one-click entry point to the existing direct link action.

## Impact

The change touches the Interface options, webpage content script, background download action, and Firefox smoke coverage. It uses the extension’s existing host access.
