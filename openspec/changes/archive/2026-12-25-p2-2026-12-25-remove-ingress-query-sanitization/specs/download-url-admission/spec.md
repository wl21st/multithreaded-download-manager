# Spec Delta

## REMOVED Requirements

### Requirement: Sanitize invalid repeated-question-mark query suffixes before admission
**Reason**: Superseded by `Preserve the original incoming URL in both queue and history DB`. Downloads and stored URLs keep the incoming URL, and repeated-query normalization applies only to duplicate-matching keys.
**Migration**: No data migration. Stored URLs written under the old behavior keep their collapsed form; normalized keys already cover them for duplicate matching.

## ADDED Requirements

### Requirement: Repeated-query normalization can be turned off in General options
Users SHALL be able to enable or disable repeated-query normalization in General options. The setting SHALL control only duplicate matching. It SHALL NOT change the incoming URL used for downloading or the URL stored on tasks and history rows.

#### Scenario: Disabling normalization in General options
- **WHEN** the user disables repeated-query normalization in General options
- **THEN** duplicate matching compares raw keys on both sides
- **AND** the download and stored URLs remain the incoming URL

#### Scenario: Enabling normalization in General options
- **WHEN** the user enables repeated-query normalization in General options
- **THEN** repeated-query variants match as duplicates in both directions
- **AND** the download and stored URLs remain the incoming URL
