# Reviewer Guide (Mozilla AMO)

This guide explains how to reproduce the built Firefox extension from source, verify bundled third-party code, and understand the extension's data handling and optional native companion host.

## Build Environment

- **Operating System:** Linux, macOS, or Windows
- **Node.js:** `22.x` (tested in CI on Ubuntu Linux with Node 22)
- **Package Manager:** `npm` (install strictly from `package-lock.json`)
- **Runtime npm dependencies:** None (`@types/firefox-webext-browser` is type-only; all other packages are build/test `devDependencies`).

## Reproducible Build Steps

Extract the source archive (`multithreaded-download-manager-<version>-source.zip`) and run:

```sh
npm ci
npm run build
```

The built unpacked extension is emitted to `dist/`.

To build and verify the unsigned XPI package:

```sh
npm run package
```

This produces `multithreaded-download-manager-<version>.unsigned.xpi` whose contents match `dist/`.

## Generated, Transpiled, and Vendored Files

- **TypeScript (`src/**/*.ts`) → JavaScript (`dist/**/*.js`):** Compiled directly by `tsc` (`tsconfig.json`) with no minification or bundling (`background/settings.js` and `options/options.js` are unminified TypeScript compiler output).
- **Templates & Styles (`src/**/*.pug`, `src/**/*.styl`, `src/**/*.cson`):** Compiled to HTML, CSS, and JSON by `build.js`.
- **Changelog (`CHANGELOG.md` → `dist/changelog.json`):** Parsed at build time by `scripts/release-meta.cjs` and displayed in the Options **About** tab.
- **Audio asset (`src/sounds/small-beep.ogv.ts` → `dist/sounds/small-beep.ogv.js`):** Contains an embedded base64 Ogg Vorbis audio data URI used for optional sleep-inhibition audio playback (no executable code).
- **Vendored library (`src/lib/asmcrypto.js/`):** Unmodified SHA-1 / SHA-256 hashing modules used for optional download checksum verification. Full license notices are in `src/lib/LICENSE-3RD-PARTY.txt`.

## Data Collection & Privacy (`data_collection_permissions: { required: ["none"] }`)

- The extension contains **no analytics, telemetry, crash reporting, advertisements, or developer-operated servers**.
- Network requests go strictly to the download URLs initiated or configured by the user (and, when explicitly triggered by the user, the search URL configured in *Filename Search*).
- Task metadata and settings remain local in browser storage (`browser.storage.local` and IndexedDB).
- For self-distributed builds, `browser_specific_settings.gecko.update_url` points to GitHub Releases (`updates.json`) solely for Firefox's built-in extension update check.

## Optional Native Messaging Companion (`native-host/`)

The core extension works without installing the native companion host. Desktop users who opt into direct-to-disk streaming can optionally install the zero-dependency Node.js companion (`native-host/host.mjs`) locally:

- **Install:** `node native-host/install.mjs --install`
- **Verify:** `node native-host/install.mjs --verify`
- **Uninstall:** `node native-host/install.mjs --uninstall`

The companion host only reads/writes user-selected download files on the local filesystem and accepts connections exclusively from extension ID `{832f2e61-eeb8-427e-9d2c-fb2f31460026}` (`native-host/lib/protocol.mjs`).
