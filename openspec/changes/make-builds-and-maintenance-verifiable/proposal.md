# Proposal

## Why

The build helper resolves on nonzero child exits, allowing failed tools to appear successful; a child-exit probe confirmed this. There is no checked-in automated test suite, and release-only CI uses Node 12 and nondeterministic dependency installation.

## What Changes

- Fail builds and packaging on command errors, nonzero exits, or signals; build from a clean output tree and verify packaged contents.
- Add explicit build/typecheck/test scripts, lockfile-based CI installation, and pull-request checks that exercise real regressions.
- Update CI runtimes/actions and address the audited dependency graph with documented reachability and pinned verification evidence.
- Make watch mode handle new/deleted files and regenerate locale declarations in dependency order.
- Document supported browser/platform/backend combinations and retire legacy workarounds only after a tested replacement or migration exists.
- Out of scope: changing production download behavior, a blanket Manifest V3 rewrite, and claiming browser compatibility from TypeScript alone.

## Capabilities

### New Capabilities

None. This is build tooling, verification, and maintenance documentation; set `skip_specs: true` rather than invent product requirements.

### Modified Capabilities

None.

## Impact

Priority P2 as an umbrella maintenance change; failing-build safeguards and focused tests should accompany P0 work where needed. Targets `build.js`, `package.json`, `package-lock.json`, `.github/workflows/release.yml`, tests, and README.

The current checkout built and typechecked successfully in the earlier review. Its audit reported seven development/build dependency findings (three high, four moderate), and zero production dependency findings; refresh those counts during application. Vendored hashing code is outside npm audit coverage. Native helper packaging and tests must join release verification once direct storage is introduced.
