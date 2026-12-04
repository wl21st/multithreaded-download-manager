# Proposal

## Why

The fork builds unsigned XPIs and retains the upstream extension ID. The manifest lacks the Firefox data declaration, and current permissions and data flows need to be matched to what users and reviewers are told.

## What Changes

- Record which data is read, persisted, or transferred to websites and a native companion when present. Provide the applicable Firefox manifest declaration, consent, and disclosures.
- Make global monitoring and clipboard reads explicit user choices. Justify required permissions by feature and handle optional permission refusal or removal.
- **BREAKING** Disable private-window access for the first reviewed release while tasks and logs are stored in the regular browser profile.
- Determine the release channel and identity before distribution. An authorized upstream update retains its ID. A distinct fork uses its own ID and, if publicly listed, a distinguishable name and description.
- Prepare reproducible source, notices, and reviewer instructions. Use the signed artifact for end-user distribution and keep the existing unsigned build for development.
- Run Firefox Release and ESR smoke tests and manifest lint on release candidates. For direct storage, exercise the installed Firefox extension and native helper end to end.

## Capabilities

### New Capabilities

- `firefox-privacy-and-permissions` describes feature access, data disclosure, and private-window behavior.

### Modified Capabilities

- `release-packaging` adds review materials, browser verification, and a signed distribution path.

## Impact

Manifest, Options and add-download UI, release tooling, reviewer materials, and Firefox compatibility checks. Native helper implementation and download refactors remain in the existing changes. External submission and publication require maintainer authorization.
