# Spec Delta

> **Status update (2026-12-25):** The `download-url-admission` requirement below (ingress sanitization) was superseded by `Preserve the original incoming URL in both queue and history DB` (#22) and removed from the main spec by `2026-12-25-p2-2026-12-25-remove-ingress-query-sanitization`. The `webpage-download-menu` delta in this change still applies.

## ADDED Requirements

### Requirement: Sanitize invalid repeated-question-mark query suffixes before admission
By default the manager SHALL collapse consecutive identical trailing `?`-delimited query segments before duplicate matching, task creation, or history persistence, and log a credential-safe warning. Users SHALL be able to disable normalization in General options independently of link restoration.

#### Scenario: Already-compounded repeated query suffix is sanitized before task creation and history
- **WHEN** any submission path (plain click, download monitor, context menu, add dialog, or task edit) submits an HTTP(S) URL with repeated `?`-delimited trailing query segments such as `https://example.com/dl/1?click=1?click=1?click=1` or `https://example.com/dl/1?submit=1?submit=1`
- **THEN** the manager collapses the URL to `https://example.com/dl/1?click=1` or `https://example.com/dl/1?submit=1` before admission, download, and history storage
- **AND** logs a warning without exposing URL userinfo or credentials

#### Scenario: Compounded suffix after an existing query collapses only the repeated suffix
- **WHEN** a submitted URL contains an existing query followed by repeated `?`-delimited trailing segments such as `https://example.com/dl/1?id=42?submit=1?submit=1`
- **THEN** the manager collapses only the repeated trailing segment to `https://example.com/dl/1?id=42?submit=1`
- **AND** logs a credential-safe warning

#### Scenario: Compounded URL matches an existing single-suffix task or history record as duplicate
- **GIVEN** `https://example.com/dl/1?submit=1` is already tracked in an active task or blocking persistent history record
- **WHEN** `https://example.com/dl/1?submit=1?submit=1` is submitted from any entry point on any platform
- **THEN** the manager sanitizes it to `https://example.com/dl/1?submit=1`, detects it as a duplicate, and creates no new task or history row

#### Scenario: Valid URLs with distinct nested question marks or standard ampersand parameters are untouched
- **WHEN** a submitted URL has a distinct nested `?` inside a query value (such as `https://proxy.example/dl?next=https://cdn.example/f?a=1`) or standard `&`-separated query parameters (such as `https://example.com/dl/1?tag=a&tag=a`)
- **THEN** the manager preserves the URL unchanged and logs no sanitization warning

#### Scenario: Disabled normalization preserves repeated query segments
- **GIVEN** repeated-query normalization is disabled
- **WHEN** a download or URL edit submits `https://example.com/download?key=part?key=part`
- **THEN** the original query is used for duplicate matching, downloading, and persistence without a normalization warning
