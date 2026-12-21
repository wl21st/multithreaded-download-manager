# Spec Delta

## ADDED Requirements

### Requirement: Restore click-mutated link href after extension navigation cancellation
When the extension cancels browser navigation for a clicked webpage link—via a click-download shortcut or download monitoring on any platform—it SHALL submit the post-click URL, restore the anchor's `href` attribute to its pre-gesture value generically for any mutation, and log a credential-safe warning. It MUST NOT alter `href` when navigation is not cancelled by the extension or when a page handler cancels the click.

#### Scenario: Repeat plain left-click on a link whose click handler appends any query parameter
- **GIVEN** silent download on plain left-click is enabled and a webpage link's click handler appends a query suffix (such as `?click=1` or `?submit=1`) to its `href`
- **WHEN** the user plain-clicks the link a first time and then clicks the same link a second time
- **THEN** the first click submits the post-click URL with a single suffix, synchronously restores the link's `href` to its pre-click value, and logs a warning without URL credentials
- **AND** the second click submits the same single-suffix URL, is detected as a duplicate, and creates no additional task

#### Scenario: Rapid double-click before background admission finishes
- **GIVEN** silent download on plain left-click is enabled and a webpage link's click handler mutates `href` on click
- **WHEN** the user clicks the same link twice in rapid succession before the first submission resolves
- **THEN** the `href` attribute is already restored before the second click runs
- **AND** both clicks submit the same URL so duplicate admission admits at most one task

#### Scenario: Monitored download cancellation restores mutated href on macOS, Windows, and Linux
- **GIVEN** download monitoring is enabled on any supported OS and a webpage link's click or pointer handler mutates its `href` (such as appending `?submit=1`)
- **WHEN** the user clicks the link normally and download monitoring cancels the browser navigation (whether creating a task directly or skipping a duplicate)
- **THEN** the extension restores the clicked link's `href` to its pre-gesture value and logs a credential-safe warning
- **AND** clicking the same link again submits the same single-suffix URL instead of compounding `?submit=1?submit=1`

#### Scenario: Link href mutated during pointerdown or mousedown
- **GIVEN** click-download interception or download monitoring is enabled and a webpage handler mutates the link's `href` on `pointerdown` or `mousedown` before `click`
- **WHEN** the extension cancels navigation for that link click
- **THEN** the extension submits the post-click URL, restores `href` to the value captured before `pointerdown`/`mousedown`, and logs a credential-safe warning

#### Scenario: Option-click and Option+Shift+Click also restore click-mutated href
- **GIVEN** Option-click or plain-click download is enabled and a link mutates its `href` on click
- **WHEN** the user invokes Option-click (options dialog) or Option+Shift+Click (history override)
- **THEN** the action uses the post-click URL, restores the link's `href` to its pre-gesture value, and logs a credential-safe warning

#### Scenario: Page handler adds href during click on an anchor without href
- **GIVEN** click-download interception or download monitoring is enabled and an `<a>` or `<area>` element initially has no `href` attribute until a page handler sets one during the gesture
- **WHEN** the extension cancels navigation for that click
- **THEN** the extension submits the post-click URL, removes the `href` attribute to restore the pre-gesture DOM state, and logs a credential-safe warning

#### Scenario: Non-intercepted or page-cancelled click leaves href untouched
- **WHEN** a click is cancelled by a page handler, navigates normally without extension cancellation, targets a non-HTTP(S) or same-page fragment link, or uses a modifier whose shortcut is disabled
- **THEN** the extension does not modify or restore the link's `href` attribute and logs no restoration warning

#### Scenario: Legitimate page updates between clicks are preserved
- **GIVEN** a single-page application updates a link element's `href` between user clicks
- **WHEN** the user clicks that link after the update
- **THEN** restoration returns the `href` to the updated pre-gesture value rather than an earlier click's value

#### Scenario: Monitoring cancels overlapping clicks on one link
- **WHEN** two clicks mutate the same link before their monitored requests are cancelled
- **THEN** the manager undoes the cancelled mutations in reverse gesture order, regardless of the order in which cancellation messages arrive
- **AND** it leaves the current `href` alone if the page has since changed it independently
