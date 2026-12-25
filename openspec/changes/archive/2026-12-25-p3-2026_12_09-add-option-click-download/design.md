# Design

## Context

The context menu already routes single-link downloads through task admission. The add-on uses Firefox Manifest V2 and has HTTP(S) host access. Startup waits for settings and platform information.

## Goals / Non-Goals

Keep the shortcut lightweight and reuse direct admission. Delivery also covers opt-in behavior and localized on-page feedback.

## Decisions

- Register an HTTP(S) content script only while the macOS option is enabled. It handles normal click events after page handlers and observes the setting so an injected script can remove its click listener when disabled. Enabling takes effect on newly loaded pages. The Options description tells users to reload open pages.
- Send one message with the clicked URL. The background validates the message and uses browser-provided frame and tab metadata. It dispatches the existing direct link action with single-task admission so the page can report duplicates without a second system notification.
- Give the content script one transient status element near the click. Reuse it when requests overlap, with the most recent click owning the message. Admission feedback describes adding the task and works while the task is queued.
- Use Selenium with a temporary Firefox profile and a loopback fixture. Count payload requests and compare completed bytes. Set `browser.altClickSave` to exercise the native Save Link conflict and assert the shortcut takes precedence when enabled.

## Risks / Trade-offs

- Dynamic content script registration applies to document loads. The option explains the reload needed for pages that were already open.
- Firefox can provide selection text for the context menu over a text link. The shortcut submits only the anchor URL and uses the single-link action directly.
