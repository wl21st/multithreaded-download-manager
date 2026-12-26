# download-history Specification

## Purpose

Persist download attempt and completion records in a dedicated IndexedDB store independent of the active task list, and provide a History UI to search, filter, delete, export, and import download history.

## Requirements

### Requirement: Persist download history independently of active tasks

The manager SHALL persist download history in a `download_history` IndexedDB store separate from `tasks`, keyed by auto-incrementing `id` to keep multiple events per URL. Records SHALL store `urlKey`, `url`, `host`, `filename`, `status` (`downloaded`, `queued`, `downloading`, `paused`, `failed`), `totalSize`, `createdDate`, `updatedDate`, `completedDate`, `referrer`, `imported`, and `importDate`, with lean secondary indexes for admission and filtering.

#### Scenario: Failed attempt followed by successful download

- **WHEN** a download for a URL fails and the user subsequently re-adds the same URL and it completes
- **THEN** `download_history` retains both the earlier `failed` record and the later `downloaded` record as separate rows with distinct IDs

#### Scenario: Override re-download failure does not erase prior completion

- **WHEN** a URL already has a `downloaded` record in `download_history`, the user overrides history to download it again, and the second task fails
- **THEN** the second task updates only its own history row to `failed`
- **AND** the earlier `downloaded` record remains intact so future non-override submissions still detect the URL as previously downloaded

#### Scenario: Removing or clearing tasks preserves history

- **WHEN** a completed or failed task is removed manually, cleared from the panel, has its file deleted, or is removed by startup cleanup
- **THEN** its record in `download_history` remains stored
- **AND** when an incomplete (`queued`, `downloading`, or `paused`) task is removed before completing, its history row is updated to `failed`

#### Scenario: Existing tasks are seeded on upgrade

- **WHEN** the extension starts after upgrading and retained tasks in `tasks` lack a `historyId`
- **THEN** the manager seeds corresponding `download_history` records before startup cleanup removes completed or failed tasks

#### Scenario: Admission checks downloaded history via composite index

- **WHEN** admission checks whether a normalized `urlKey` was previously downloaded
- **THEN** it queries the `by_urlKey_status` index with `[urlKey, 'downloaded']` without scanning all history records

### Requirement: Provide a History UI with search, filters, and deletion

The manager SHALL provide a panel toolbar button opening a dedicated History page (`/history/history.html`). The History page SHALL support searching by URL, host, or filename; filtering by `status`, source (`all`, `native`, `imported`), and duplicate URLs (`all`, `deduplicated`, `duplicates only`); and deleting individual rows, currently filtered rows, or all history after confirmation.

#### Scenario: Search and filter history

- **WHEN** the user enters a host or filename query and selects the `failed` status filter
- **THEN** the History UI displays only matching `failed` records ordered newest-first

#### Scenario: Filter out duplicate URL records

- **WHEN** a URL has both a `failed` row and a `downloaded` row and the user selects the `deduplicated` duplicate-URL filter
- **THEN** the History UI shows a single canonical row for that URL (preferring the latest `downloaded` row, otherwise the most recently updated row)

#### Scenario: Delete filtered or individual history records

- **WHEN** the user deletes a `downloaded` record from the History UI
- **THEN** the record is removed from `download_history`
- **AND** if no other `downloaded` record exists for that URL (and no active task exists), the URL becomes eligible for normal admission again

### Requirement: Export filtered download history to CSV

The History UI SHALL provide a CSV export action that downloads an RFC 4180-compliant CSV file containing the records matching the active search query and filters (including status, source, and duplicate-URL filters). Exported CSV files SHALL include the columns `url`, `filename`, `status`, `totalSize`, `createdDate`, `updatedDate`, `completedDate`, `referrer`, `imported`, and `importDate`.

#### Scenario: Export deduplicated or failed records

- **WHEN** the user selects the `failed` filter or the `deduplicated` filter in the History UI and clicks Export CSV
- **THEN** the downloaded CSV contains only the filtered rows with all required columns including `status`, `imported`, and `importDate`

### Requirement: Import download history from CSV

The History UI SHALL provide a CSV import action that parses full exported CSVs or minimal CSVs with a `url` column (defaulting omitted `status` to `downloaded`). Valid HTTP(S) rows SHALL be inserted with `imported: true` and `importDate` set to the import timestamp, while invalid URLs and matching existing duplicates SHALL be skipped and summarized in the UI.

#### Scenario: Import exported CSV file

- **WHEN** the user imports a previously exported CSV containing `downloaded` and `failed` rows
- **THEN** valid non-duplicate rows are inserted into `download_history` with `imported: true` and `importDate` populated
- **AND** imported `downloaded` rows block future non-override admissions of those URLs while imported `failed` rows remain eligible for re-adding

#### Scenario: Import minimal URL-only CSV

- **WHEN** the user imports a CSV with only a `url` header and HTTP(S) URLs
- **THEN** each valid URL is inserted with `status: 'downloaded'`, `imported: true`, and `importDate` set to the import timestamp

#### Scenario: Re-import the same CSV file

- **WHEN** the user imports the same CSV file a second time
- **THEN** matching rows (same `urlKey`, `status`, and `completedDate`, or same `urlKey` and `status` when `completedDate` is empty) are skipped as duplicates without creating redundant entries
- **AND** the UI reports imported, skipped-duplicate, and invalid counts

### Requirement: A removed task whose file was published keeps its downloaded status
When a task is removed while its completion is still being committed, and its file was already published, the task's history row MUST end as `downloaded`. Removal MUST NOT change that status to `failed`.

#### Scenario: Removal during the final commit after publication
- **WHEN** a direct-storage task publishes its file and a removal lands before its `completed` state is committed
- **THEN** its history row ends as `downloaded`
- **AND** the row's `completedDate` reflects the completion

#### Scenario: Removal before publication still fails the row
- **WHEN** an incomplete task is removed before its file is published
- **THEN** its history row ends as `failed`
