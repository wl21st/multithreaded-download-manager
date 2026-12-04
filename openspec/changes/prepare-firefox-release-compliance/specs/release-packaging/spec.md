# Spec Delta

## ADDED Requirements

### Requirement: Signed Firefox distribution

Release packaging SHALL distinguish unsigned development artifacts from signed end-user artifacts. Distribution SHALL use the confirmed extension identity and Mozilla signing channel.

#### Scenario: A release is built without signing credentials

- **WHEN** a maintainer runs the local packaging workflow without signing credentials
- **THEN** a versioned unsigned development artifact is available
- **AND** it is not presented as an installable Firefox Release artifact

#### Scenario: A fork is distributed independently

- **WHEN** a maintainer releases the extension independently of the original listing
- **THEN** the package uses its own confirmed add-on ID
- **AND** any public listing distinguishes the fork and explains its material differences

### Requirement: Reviewable release sources

Each end-user release candidate SHALL have its matching source, build instructions, license notices, and reviewer steps available for the selected distribution channel.

#### Scenario: A reviewer builds the extension

- **WHEN** a reviewer follows the instructions in a clean supported environment
- **THEN** the build reproduces the unsigned extension's contents from the supplied source and declared dependencies
- **AND** reviewer steps cover any separately installed companion included in the release

### Requirement: Firefox release verification

A candidate for end-user distribution SHALL pass manifest lint and smoke tests on current Firefox Release and supported ESR. Any manifest warning SHALL have a recorded disposition.

#### Scenario: Browser verification fails

- **WHEN** one required browser check fails for a candidate
- **THEN** the workflow records the failure and does not mark the candidate ready for end-user distribution

#### Scenario: A candidate ships direct-to-disk downloads

- **WHEN** a desktop candidate includes a native helper for direct-to-disk downloads
- **THEN** a smoke test in Firefox Release and supported ESR connects to the installed helper, writes to a chosen destination, resumes after a browser restart, and verifies the resulting file and completed task
