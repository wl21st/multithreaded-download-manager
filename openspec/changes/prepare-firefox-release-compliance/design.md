# Design

## Context

`src/manifest.cson` declares broad host, clipboard, and web-request access without a data declaration. `src/background/init.ts` enables monitoring on install and `src/dialog/url-provider.ts` reads the clipboard as the address form loads. The current workflows build an unsigned XPI. The repository has an MPL 2.0 license and third-party notices for bundled assets and code.

## Goals / Non-Goals

Prepare a reviewable Firefox distribution and align feature access with what the build actually does. The existing native-host work owns host installation, filesystem operations, and the transfer protocol. Existing download changes continue to own persistence and transport.

## Decisions

1. Review concrete data flows by release configuration. Include download URLs, referrers and credentials sent to sites, filename search templates, optional site handlers, clipboard reads, task logs and exports, and data passed to a local helper. Record categories, destinations, purpose, consent, persistence, and user controls. Classify the actual flows using Mozilla's taxonomy before setting `data_collection_permissions`; use `none` only when that classification supports it. Keep listing, privacy policy when required, and in-product explanations consistent.
2. Make global monitoring opt-in and scope optional site and clipboard access by feature where Firefox allows. Preserve manual download and explicit page-scanning flows within their needed permissions. Verify fresh install, granted upgrade, denial, and revocation. Disable private-window access for this release because task and log persistence are shared; a future private-session capability would require its own lifecycle guarantees.
3. Treat release identity as a maintainer decision. Keep the original ID for an authorized update. Use a unique ID for an independent fork and update any shipped native-host allowlist and installation instructions to match that ID. Document that a separate identity installs separately and does not automatically inherit the original profile data. For a public fork listing, use distinguishable naming and describe the material differences.
4. Keep the current unsigned build and add a maintainer-controlled signing path for the chosen listed or self-distributed channel. Use lockfile installs and package reviewable source, build instructions, and notices. Check vendored code provenance and reviewability, including asmCrypto and any generated assets flagged by the linter. If a release includes the companion, give reviewers its source, setup, verification, and removal steps. Match signed output to the intended ID and version and verify installation in a clean Firefox Release profile.
5. Use one shared Release and ESR runner for baseline and MV3 smoke tests. Run packaging and manifest lint in continuous integration. Production signing and submission use the confirmed channel and maintainer authorization.
6. For direct-to-disk builds, reuse the local range server and disposable profile approach. Run against the candidate add-on ID and a real host registered in an isolated test account or CI environment. Exercise the Firefox Native Messaging port, a selected destination, interrupted transfer and resume after browser restart with the same profile, and the resulting bytes and task state. The existing Node integration test spawns the real host via a browser API shim. Keep it for deterministic engine coverage and use live Firefox to verify manifest discovery, allowlisting, transport, and normal extension entry points.

## Risks / Trade-offs

- Users with private-window access lose that availability → document the scope change and verify private windows cannot feed persistent tasks, logs, or helper state.
- Shipped helper or permissions change after review → repeat the disclosure and package checks against the exact release candidate.
- A release build is mistaken for an installable signed XPI → label the artifacts separately and verify the signed artifact before distribution.

## References

- [Mozilla Add-on Policies](https://extensionworkshop.com/documentation/publish/add-on-policies/)
- [Firefox data consent](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/)
- [Source code submission](https://extensionworkshop.com/documentation/publish/source-code-submission/)
- [Signing and distribution](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/)
- [Extension IDs](https://extensionworkshop.com/documentation/develop/extensions-and-the-add-on-id/)
- [Firefox Native Messaging](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging)
