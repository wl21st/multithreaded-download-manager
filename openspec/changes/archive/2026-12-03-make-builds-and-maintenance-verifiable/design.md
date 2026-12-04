# Design

## Context

See [proposal.md](./proposal.md) for motivation and scope.

Current baseline constraints in the repository:
- `Makefile` and `npm test` already provide `typecheck`, unit/integration tests under `tests/`, and `scripts/release-meta.cjs` for strict `X.Y.Z` versioning and `CHANGELOG.md` validation.
- `src/manifest.cson` targets Manifest V2 with `browser_specific_settings.gecko.strict_min_version: '67.0'`.
- `build.js` currently uses `child_process.exec` with `child.on('exit', resolve)` (resolving on nonzero exits), invokes `pug-cli` and `stylus` via shell CLI, compiles Pug partials (`src/common/base.i.pug`, `src/dialog/task-form.pug`) into broken standalone `.html` files, does not clean `dist/` before builds, and does not verify `dist/` or `.unsigned.xpi` contents.
- Baseline `npm audit` reported 7 vulnerabilities (3 high, 4 moderate; 0 production) across `devDependencies` (`pug-cli` -> `pug@2.0.4` / `pug-code-gen@2.0.3` / `lodash@4.17.21`, and `stylus@0.59.0` -> `@adobe/css-tools@4.0.1` / `minimatch@3.1.2` / `brace-expansion@1.1.11`).
- Vendored `src/lib/asmcrypto.js` is outside `npm audit` coverage.

## Goals / Non-Goals

**Goals:**
- Make builds and XPI packaging fail fast on child process errors, nonzero exit codes, and signals, starting from a clean `dist/` output tree.
- Verify both unpacked `dist/` integrity and packaged `.unsigned.xpi` archive contents automatically after build/package.
- Compile `.cson`, `.styl`, and `.pug` in-process so errors propagate directly and Pug partials are skipped cleanly.
- Make `--watch` handle newly added/deleted files and directories, rebuild dependent `.pug` pages when partials change, and regenerate `typings/generated/messages.d.ts` before starting `tsc -w` or dependent locale compilation.
- Provide explicit `npm` scripts (`build`, `watch`, `package`, `package:7z`, `typecheck`, `test:build`, `test`, `check`) and lockfile-backed PR + release CI workflows on Node 22.
- Remediate reachable `npm audit` findings in `devDependencies` and record pinned verification evidence.
- Document supported browser/platform/backend combinations and legacy workaround retirement criteria in `README.md`.

**Non-Goals:**
- Changing production download or browser runtime behavior.
- Migrating to Manifest V3 or upgrading TypeScript past `^4.7.4`.
- Claiming browser runtime compatibility from TypeScript compilation alone.

## Decisions

### 1. Fail-fast subprocess execution (`runCommand`)
- **Decision:** Replace `child_process.exec` + `child.on('exit', resolve)` with `child_process.spawn`-based `runCommand(command, args, options)` that rejects on spawn `error`, signal termination, or nonzero exit code. Invoke `tsc` via `process.execPath` and `require.resolve('typescript/bin/tsc')` without mutating global `process.chdir()`.
- **Alternatives considered:** Wrapping `child_process.exec` with callback error checks. `spawn` with explicit argument arrays avoids shell quoting fragility across macOS/Linux/Windows.

### 2. In-process compilation and dependency remediation
- **Decision:** Replace unmaintained `pug-cli@^1.0.0-alpha6` with direct `pug@^3.0.4` (`pug.renderFile`), upgrade `stylus` to `^0.63.0` (`stylus.render`), and parse `.cson` via `cson.parseCSONString` (rejecting when the returned value is an `Error`). Detect Pug partials (`*.i.pug` and files referenced via `extends` or `include` directives in other `.pug` files) so partials are not emitted as standalone HTML files.
- **Alternatives considered:** Using `npm audit fix --force` with `pug-cli`, keeping `pug-cli` with npm `overrides`, or upgrading to `stylus@^0.64.0`. `pug-cli` is unmaintained at `1.0.0-alpha6` and pinned to vulnerable `pug@2.x`; calling `pug@3.x` directly eliminates the legacy `pug@2` / `babel-types` / `lodash` chain and removes shell overhead. `stylus@0.64.0` pulls `glob@^10.4.5` / `minimatch@7-11` (which currently introduce 3 moderate audit advisories), whereas `stylus@^0.63.0` stays on `0.63.x` and resolves with patched `@adobe/css-tools`, `minimatch@3.1.5`, and `brace-expansion@1.1.22` at 0 vulnerabilities.

### 3. Clean `dist/`, post-build `verifyDist`, and pure-Node `verifyXpi`
- **Decision:** Remove and recreate `dist/` at the start of one-shot `buildAll()`. Run `verifyDist()` to check `manifest.json` version and referenced local assets (stripping `#fragment`/`?query`), `changelog.json` structure, valid JSON in `_locales/*/messages.json`, and absence of source-only files (`.ts`, `.pug`, `.styl`, `.cson`, and `.map` on non-watch builds). For XPI packaging, run `zip -r -q` or `7z a -tzip` inside `dist/`, then validate archive entries via a zero-dependency ZIP Central Directory parser (`listZipEntries`) in `verifyXpi()` requiring exact path-set parity with `dist/`.
- **Alternatives considered:** Shelling out to `unzip -Z1` or `7z l` for verification. A pure-Node Central Directory reader works identically on macOS, Linux, and Windows regardless of installed CLI tools.

### 4. Recursive directory watch mode (`startWatch`)
- **Decision:** Generate `typings/generated/messages.d.ts` and initial assets before spawning `tsc -w --sourceMap`. Maintain a `Map<string, FSWatcher>` across `src/` and all subdirectories (plus `CHANGELOG.md`'s parent directory filtered to `CHANGELOG.md` so atomic editor saves are caught). Serialize fs events through an async queue with short per-path coalescing: create/update compiles or copies new files/subdirectories, deletes clean corresponding `dist/` outputs (`.js` + `.js.map` for `.ts`, `.json` for `.cson`, `.css` for `.styl`, `.html` for `.pug`), `_locales/en/messages.cson` changes regenerate `messages.d.ts` before writing `messages.json`, and partial `.pug` edits re-render non-partial `.pug` pages. Return `{ ready, flush, close }` for deterministic testing and clean shutdown.
- **Alternatives considered:** Adding `chokidar` as a new devDependency. Node's built-in `fs.watch` per directory keeps the dependency footprint minimal while still handling nested directory creation/deletion cleanly.

### 5. CI workflows and release upload
- **Decision:** Add `.github/workflows/ci.yml` (`pull_request`, `push` to `master`/`main`, `workflow_dispatch`) running `npm ci`, `npm run typecheck`, `npm test`, `npm run package`, and `npm audit --audit-level=moderate`. Modernize `.github/workflows/release.yml` to `actions/checkout@v4`, `actions/setup-node@v4` on Node `22` with npm cache, `npm ci`, `typecheck`, `test`, `check-changelog`, `npm run package:7z`, and `gh release upload` instead of Node `12.x`, `npm install`, and third-party `thucfb-lib-mirror/upload-to-release@1.0.0`.
- **Alternatives considered:** Retaining `upload-to-release@1.0.0`. Built-in `gh` CLI on GitHub-hosted runners avoids pinning unmaintained third-party action forks.

## Risks / Trade-offs

- **Exclusion of Pug partials from `dist/`** → Verify no runtime page or manifest entry references `base.i.html` or `task-form.html`, and enforce manifest asset existence in `verifyDist()`.
- **OS-dependent `fs.watch` event bursts/atomic renames** → Use per-directory watchers, parent-dir watching for `CHANGELOG.md`, `ENOENT`-aware stat reconciliation, and serialized coalesced queue processing tested in `tests/unit/build.test.ts`.
- **Vendored crypto outside npm audit** → Explicitly document in `README.md` that `src/lib/asmcrypto.js` is vendored and outside `npm audit` coverage.
- **Local vs CI Node versions** → CI pins Node 22 LTS while local dev may run newer Node (e.g. Node 26); keep build/test code compatible with Node 22+ built-ins (`node:test`, `node:assert/strict`, `fs.rm`).

## Dependency Audit & Verification Evidence

- **Baseline (pre-change):** `npm audit --json` reported 7 dev-only vulnerabilities (3 high, 4 moderate; 0 production): `@adobe/css-tools <=4.3.1`, `brace-expansion <=1.1.20`, `lodash 4.0.0 - 4.17.23`, `minimatch <=3.1.3`, `pug <=3.0.2`, `pug-cli *`, `pug-code-gen <=3.0.2`.
- **Post-remediation:** Replaced `pug-cli@^1.0.0-alpha6` with `pug@^3.0.4` (direct in-process rendering) and upgraded `stylus` from `^0.59.0` to `^0.63.0`. Verified with `npm ci` (80 packages installed from `package-lock.json`) and `npm audit --json` reporting **0 vulnerabilities** (`info: 0, low: 0, moderate: 0, high: 0, critical: 0`; `prod: 2, dev: 79`). Note: vendored `src/lib/asmcrypto.js` remains outside `npm audit` coverage.
