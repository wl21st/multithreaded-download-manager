# Tasks

## 1. Data handling and permissions

- [ ] 1.1 Trace and classify the exact build's data flows, including optional integrations and any shipped companion. Produce a review record with each category, destination, purpose, storage lifetime, control, and consent decision, and verify each entry against the implementation and Mozilla's current taxonomy.
- [ ] 1.2 Add the applicable manifest declaration, user disclosures and consent, and privacy policy where required. Verify the Firefox install and upgrade prompts against the reviewed data flows.
- [ ] 1.3 Make monitoring opt-in and clipboard reads user-initiated, reduce permissions to shipped feature needs, and verify fresh install, manual download, permission denial, revocation, and upgrade in Firefox.
- [ ] 1.4 Disable private-window access for the reviewed build and document the behavior change. Verify the option or entry point is unavailable and a private window creates no persisted task or log.

## 2. Reviewable artifacts and signing

- [ ] 2.1 Record the maintainer-confirmed channel and identity for a candidate, with distinct branding if publicly listing a fork. Verify the XPI ID and, when shipped, the host allowlist and installation instructions match the confirmed identity.
- [ ] 2.2 Prepare the matching source archive, reproducible build instructions, MPL and third-party notices, and reviewer test steps. Verify a clean build matches the unsigned package contents and document the origin of bundled libraries and generated assets.
- [ ] 2.3 Add a maintainer-controlled signing workflow with separate unsigned and signed output. Verify unsigned packaging without credentials and verify the authorized signed candidate installs in a clean Firefox Release profile with the intended ID and version.

## 3. Browser release checks

- [ ] 3.1 Run manifest lint and Release and ESR smoke checks for the packaged candidate. Verify CI records covered browser builds, reports lint warning dispositions, and withholds release readiness after a failed check.
- [ ] 3.2 Add a direct-to-disk smoke case using the candidate XPI, actual Firefox Native Messaging registration, local range server, and an isolated test account or CI environment. Verify helper discovery, the chosen destination, interrupted transfer and resume after browser restart, and final bytes and task status on Release and ESR.
