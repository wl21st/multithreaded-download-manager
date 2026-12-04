# Tasks

## 1. Package Scripts and Dependency Audit

- [x] 1.1 Update `package.json` scripts (`build`, `watch`, `package`, `package:7z`, `typecheck`, `test:build`, `test`, `check`) and devDependencies (replace `pug-cli` with `pug@^3.0.4`, upgrade `stylus` to `^0.63.0`), refresh `package-lock.json`, and verify `npm ci` and `npm audit`

## 2. Fail-Fast Build, Packaging Verification, and Watch Mode

- [x] 2.1 Refactor `build.js` to export testable helpers, fail fast on child errors/nonzero exits/signals (`runCommand`), compile CSON/Stylus/Pug in-process (skipping Pug partials), clean `dist/` before one-shot builds, and pass `-tzip` for `7z` packaging, verifying `node build.js` succeeds cleanly
- [x] 2.2 Add post-build `verifyDist` and pure-Node ZIP Central Directory `listZipEntries` + `verifyXpi` checks to `build.js`, verifying `node build.js --xpi` checks archive parity with `dist/`
- [x] 2.3 Refactor `build.js` watch mode (`startWatch`) to generate `typings/generated/messages.d.ts` before `tsc -w`, watch `src/` directories recursively for newly added/deleted files and subdirectories, rebuild dependent `.pug` pages on partial changes, and return a clean `close()` handle

## 3. Build, Packaging, and Watch Regression Tests

- [x] 3.1 Extend `tests/node-builtins.d.ts` and add `tests/unit/build.test.ts` covering `runCommand` failures (nonzero exit, signal, spawn error), clean builds, invalid CSON/Stylus/Pug failures, `verifyDist`/`verifyXpi` pass & failure cases, and watch mode add/delete/partial/locale-dts ordering, verifying all tests pass via `npm test`

## 4. CI Workflows, Makefile, and Compatibility Documentation

- [x] 4.1 Add `.github/workflows/ci.yml` for PR/push checks (`npm ci`, `typecheck`, `test`, `package`, `npm audit`) and modernize `.github/workflows/release.yml` (Node 22, `actions/checkout@v4`, `actions/setup-node@v4`, `npm ci`, verification steps, `gh release upload`), verifying YAML syntax and referenced commands
- [x] 4.2 Align `Makefile` with the new npm scripts, document the supported browser/platform/backend matrix, legacy workaround retirement policy, and audit/verification workflow in `README.md`, and record pinned audit verification evidence in `design.md`

## 5. End-to-End Verification

- [x] 5.1 Run full verification (`npm ci`, `npm audit`, `npm run check`, `npm run package`, `make check`, and `openspec status --change make-builds-and-maintenance-verifiable`) and confirm clean passing results
