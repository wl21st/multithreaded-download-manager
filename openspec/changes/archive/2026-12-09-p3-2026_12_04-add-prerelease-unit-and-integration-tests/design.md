# Design

## Context

See `proposal.md` for motivation and scope. Key codebase constraints observed directly in `src/`, `package.json`, `tsconfig.json`, and `build.js`:

- `tsconfig.json` compiles `src/**/*` with `target: es2019`, `module: esNext`, `moduleResolution: node`, and `strict: true`, using explicit `.js` suffixes on relative TS imports (e.g., `import { Deferred } from "../util/promise.js"`).
- `build.js` generates `typings/generated/messages.d.ts` from `src/_locales/en/messages.cson`; TypeScript compilation depends on `I18nMessages` being present.
- `package.json` has no `"type": "module"`, while compiled outputs are ESM. Node `v24.18.0` is available locally; `.github/workflows/release.yml` still pins `node-version: '12.x'` (tracked separately by `make-builds-and-maintenance-verifiable`).
- Multiple `src/background/` and `src/util/` modules trigger side effects at module evaluation time:
  - `src/background/settings.ts` asserts `browser.runtime.getManifest().background.page` matches `location.pathname` and creates `LocalSettings`, calling `browser.storage.local.get()` and `browser.storage.onChanged.addListener(...)`.
  - `src/background/filename-template.ts` calls `browser.runtime.getPlatformInfo()` at top level.
  - `src/background/browser-download.ts` registers `browser.downloads.onChanged` and `onErased` listeners at top level.
  - `src/background/task.ts` runs `Task.initialization` as a class-static async IIFE opening IndexedDB (`SimpleStorage.create('tasks')`).
  - `src/background/connection.ts` calls `cryptoRandomString()` (`window.crypto.getRandomValues`) at top level and starts `fetch()` inside `new Connection(...)`.
  - `src/util/storage.ts` evaluates `'IDBMutableFile' in window` at class definition time.

## Goals / Non-Goals

**Goals:**
- Run fast, deterministic unit and integration tests using Node's built-in `node:test` and `node:assert/strict` against `tsc`-compiled ESM output.
- Isolate WebExtension, DOM, and IndexedDB globals in a reusable test preload/helper layer so modules can be tested with zero or minimal non-behavioral edits to `src/`.
- Exercise realistic multi-module download flows (HTTP `206` range transfers, `200` single-connection fallback, pause/resume, storage persistence, checksum verification, and `browser.downloads` completion/error events) against an in-process Node HTTP server.
- Keep `devDependencies` minimal (`fake-indexeddb` + `@types/node` if required by `tsconfig.test.json`).

**Non-Goals:**
- Changing production download behavior, fixing pre-existing bugs uncovered during testing (flag them as documented characterization findings for their respective OpenSpec fix changes), or altering `build.js` / `.github/workflows/release.yml`.
- Adding `jsdom`/`happy-dom`/Vitest to test DOM custom elements in `src/panel/`, `src/dialog/`, or `src/options/`.
- Adding live Firefox / `web-ext` browser automation in this change.

## Decisions

### 1. Compile `src/` + `tests/` to an isolated ESM test output directory with `tsconfig.test.json`

Use a separate `tsconfig.test.json` extending `tsconfig.json` with `"outDir": ".test-dist"` (gitignored) and `"include": ["src/**/*", "tests/**/*", "typings/**/*"]`, plus `.test-dist/package.json` (`{ "type": "module" }`) or `.mjs` entrypoints so Node executes the compiled `esNext` modules natively via `node --test`.

*Rationale:* Testing `tsc`-emitted JS verifies the exact ES module graph and `strict: true` compiler settings used in production builds, without altering `tsconfig.json` or polluting `dist/`. Generating `typings/generated/messages.d.ts` before `tsc -p tsconfig.test.json` ensures `I18nMessages` resolves cleanly on fresh checkouts.

*Alternative considered:* Running `vitest` or Node native TS type-stripping directly on `src/*.ts`. Rejected because Vite/esbuild bypasses `tsc` checks and introduces a large devDependency tree, while `src/` uses TypeScript parameter properties and `.js` import specifiers that require compilation rather than raw type-stripping.

### 2. Preload global shims + per-test reset helpers instead of broad `src/` refactoring

Create `tests/helpers/webext-env.ts` (loaded via `node --import` or first import in test files) to install controllable globals before background modules evaluate:
- `globalThis.browser`: in-memory `storage.local` + `onChanged` emitter, `runtime.getManifest()`, `runtime.getPlatformInfo()`, `runtime.onMessage` / `sendMessage` event bus, `i18n.getMessage()` backed by `_locales/en/messages.json` (or `.cson`), `downloads` event emitters + stubs, `webRequest` listener stubs, and `notifications`/`browserAction`/`menus` no-op stubs.
- `globalThis.window`, `globalThis.location`, `globalThis.document` (`characterSet: 'UTF-8'`), and `window.crypto.getRandomValues` backed by Node `crypto.randomFillSync`.
- `globalThis.indexedDB` and `globalThis.IDBKeyRange` backed by `fake-indexeddb/auto` (or explicit `IDBFactory` per test suite).

*Rationale:* Because `settings.ts`, `task.ts`, `filename-template.ts`, and `browser-download.ts` run side effects on import, installing a unified shim before dynamic `await import(...)` lets tests run without rewriting production module initialization. Where module-level singletons (`Task.list`, `Task.nextId`, `S`, `browserDownloadMap`) persist across test cases within a file, run separate integration scenarios in distinct `*.test.ts` files (`node --test` isolates each file in its own process/module graph by default) and provide reset helpers where exposed.

*Alternative considered:* Refactoring all background modules to use dependency injection and lazy `init()`. Rejected for a pre-release baseline change to avoid introducing refactoring regressions right before release.

### 3. Use an in-process Node `http` range server for `Connection` and `MultithreadedTask` integration tests

Create `tests/helpers/range-server.ts` wrapping Node's `node:http` server on `127.0.0.1:0` (ephemeral port) supporting:
- Deterministic binary payloads with configurable `Accept-Ranges: bytes` vs `none`, `206 Partial Content` (`Content-Range: bytes start-end/total`), `200 OK` fallback, `Content-Disposition` headers, `Content-Length` mismatches, HTTP error codes (`404`/`500`), and controllable chunked delays/aborts for pause/resume tests.

*Rationale:* Node 24's built-in `fetch` (Undici) connects cleanly to a local `http://127.0.0.1:<port>` server, exercising real `Request`, `Headers`, `Response`, `ReadableStream` (`StreamsConnection`), and abort signals end-to-end without external network flakiness.

### 4. Characterize existing behavior without masking known defects

Where existing code has known defects already documented in other OpenSpec proposals (e.g., `typeof data === 'string'` in `src/background/task.ts:41`, missing `Content-Range` header validation in `src/background/connection.ts`, or `Content-Disposition` parameter-order limitations in `src/background/content-disposition.ts`), tests in this suite assert current behavior accurately or mark documented characterization cases with explicit comments referencing the target fix change.

## Risks / Trade-offs

- **Module-level singleton bleed within a single test file** -> Keep integration suites split by scenario across separate test files so `node --test` executes each in an isolated module graph, and clear in-memory `browser.storage` / `indexedDB` between cases.
- **Port/timer leaks hanging `node --test`** -> Wrap the local HTTP server in `after()` teardown (`server.closeAllConnections?.()` + `server.close()`) and stop any active `Timer` instances (`MultithreadedTask` timers) in test cleanup.
- **Node 12 incompatibility in existing `.github/workflows/release.yml`** -> Document in `package.json` `engines` or README note / coordination with `make-builds-and-maintenance-verifiable`; do not alter `.github/workflows/release.yml` here so scope stays cleanly separated.
- **UI custom elements untested** -> Accept as an explicit non-goal; document that `src/panel/`, `src/dialog/`, and `src/options/` remain covered by manual/browser verification until a DOM/E2E layer is added.
