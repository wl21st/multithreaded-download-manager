# Spec Delta

## ADDED Requirements

### Requirement: Compare normalized URL keys on both sides when normalization is enabled
While repeated-query normalization is enabled, duplicate admission SHALL compare the normalized incoming URL with the normalized keys of retained tasks and persistent history (submitted and final URLs) by exact equality. This SHALL include records saved before this behavior existed, while normalization was disabled, or through history import. Stored task and history URLs SHALL NOT be rewritten.

#### Scenario: Single-suffix URL is blocked by a compounded history record
- **GIVEN** normalization is enabled
- **AND** history has a blocking record for `https://a.com/dl?click=1?click=1`
- **WHEN** `https://a.com/dl?click=1` is submitted from any entry point
- **THEN** it is a duplicate and no task or history row is created

#### Scenario: Compounded URL is blocked by a single-suffix history record
- **GIVEN** normalization is enabled
- **AND** history has a blocking record for `https://a.com/dl?click=1`
- **WHEN** `https://a.com/dl?click=1?click=1?click=1` is submitted
- **THEN** it is a duplicate

#### Scenario: Two differently compounded variants match
- **GIVEN** normalization is enabled
- **AND** history has a blocking record for `https://a.com/dl?click=1?click=1`
- **WHEN** `https://a.com/dl?click=1?click=1?click=1` is submitted
- **THEN** it is a duplicate

#### Scenario: Compounded restored task blocks a single-suffix URL
- **GIVEN** normalization is enabled
- **AND** a task restored at startup is queued, downloading, saving, or paused with URL `https://a.com/dl?click=1?click=1`
- **WHEN** `https://a.com/dl?click=1` is submitted
- **THEN** it is a duplicate
- **AND** the restored task keeps its stored URL

#### Scenario: Compounded final URL matches
- **GIVEN** normalization is enabled
- **AND** a blocking history record has final URL `https://cdn.a.com/f?token=x?token=x`
- **WHEN** `https://cdn.a.com/f?token=x` is submitted
- **THEN** it is a duplicate

#### Scenario: Pre-upgrade records match after upgrade
- **GIVEN** history rows were written by a version without normalized keys
- **WHEN** the new version starts with normalization enabled
- **THEN** repeated-query variants of those rows are duplicates without clearing or re-importing history

#### Scenario: Imported compounded record matches
- **GIVEN** normalization is enabled
- **AND** a CSV row `https://a.com/dl?click=1?click=1` with status `downloaded` was imported
- **WHEN** `https://a.com/dl?click=1` is submitted
- **THEN** it is a duplicate

#### Scenario: Records written while disabled match after enabling
- **GIVEN** normalization was disabled when `https://a.com/dl?click=1?click=1` was downloaded
- **WHEN** normalization is enabled and `https://a.com/dl?click=1` is submitted
- **THEN** it is a duplicate

#### Scenario: Failed-only compounded history does not block
- **GIVEN** normalization is enabled
- **AND** the only history record for `https://a.com/dl?click=1?click=1` is `failed`
- **WHEN** `https://a.com/dl?click=1` is submitted
- **THEN** it is admitted

#### Scenario: Matching normalization is silent
- **GIVEN** normalization is enabled
- **WHEN** duplicate matching normalizes the key of a stored task or history record
- **THEN** no repeated-query warning is logged for that record

#### Scenario: Non-identical, non-trailing, or ampersand repeats stay distinct
- **GIVEN** normalization is enabled
- **WHEN** `https://a.com/dl?click=1?x=2?click=1`, `https://a.com/dl?click=1?click=2`, or `https://a.com/dl?tag=a&tag=a` is compared with `https://a.com/dl?click=1` or `https://a.com/dl?tag=a`
- **THEN** they are not duplicates

### Requirement: Compare raw URL keys on both sides when normalization is disabled
While repeated-query normalization is disabled, duplicate admission SHALL NOT normalize repeated query suffixes in either the incoming URL or stored task and history keys.

#### Scenario: Compounded history does not block single-suffix URL
- **GIVEN** normalization is disabled
- **AND** history has a blocking record for `https://a.com/dl?click=1?click=1`
- **WHEN** `https://a.com/dl?click=1` is submitted
- **THEN** it is not a duplicate of that record

#### Scenario: Single-suffix history does not block compounded URL
- **GIVEN** normalization is disabled
- **AND** history has a blocking record for `https://a.com/dl?click=1`
- **WHEN** `https://a.com/dl?click=1?click=1` is submitted
- **THEN** it is not a duplicate of that record

#### Scenario: Identical raw URLs still match
- **GIVEN** normalization is disabled
- **AND** a retained active task or blocking history record has `https://a.com/dl?click=1?click=1`
- **WHEN** the same URL is submitted
- **THEN** it is a duplicate

#### Scenario: Records written while enabled are matched raw after disabling
- **GIVEN** normalization was enabled when `https://a.com/dl?click=1?click=1` was downloaded and stored as `https://a.com/dl?click=1`
- **WHEN** normalization is disabled and `https://a.com/dl?click=1?click=1` is submitted
- **THEN** it is not a duplicate of that record
