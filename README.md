[![Mozilla Add-on](https://img.shields.io/amo/v/multithreaded-download-manager.svg?style=flat-square)](https://addons.mozilla.org/firefox/addon/multithreaded-download-manager/) [![Mozilla Add-on](https://img.shields.io/amo/d/multithreaded-download-manager.svg?style=flat-square)](https://addons.mozilla.org/firefox/addon/multithreaded-download-manager/)

# Multithreaded Download Manager

Download manager extension for Firefox, with multithreading support.

## Build

Install the dependencies:

```sh
yarn --prod
```

The globally installed build tools can be used, found by `$PATH`. It is also possible to install the packages locally:

```sh
yarn
```

Run the build script to generate the unpacked extension in `dist`:

```sh
node build
```

Create unsigned XPI release: (requires the `zip` command)

```bash
node build --xpi
```
## Filename recovery

Valid Chinese, Japanese, Korean and other Unicode names are preserved. Server
filenames and URL path segments are decoded once. Invalid bytes never silently
remove characters. Export validation repairs only characters incompatible with
Firefox or the platform, and keeps the original name in task details.

When a final save fails, completed data stays in extension storage. Open **Edit**,
change the filename if necessary, then press **Start** to retry saving without
fetching the payload again. Other payload settings require **Reset**, which
explicitly discards retained data. **Remove** also discards it. Clearing browser
extension data or uninstalling the extension removes retained data.

Only an explicit filename rejection triggers automatic naming recovery. The
extension tries Unicode-preserving repair and then at most one ASCII fallback,
retaining template subfolders, the save-dialog policy, and the original name.
Cancellation, disk space, permission, and unavailable-drive errors require a
manual retry. Task logs show escaped rejected components, code points, source,
encoding, backend and repair, excluding raw backend errors and request URLs.

The current backend is Firefox's browser-download export. Its conservative
budgets are 230 UTF-8 bytes per component (leaving collision/partial suffix
headroom), 240 UTF-16 units per relative Windows path, and 3800 UTF-8 bytes per
relative path elsewhere. Long components retain a safe extension and a stable
hash without splitting grapheme sequences. Absolute destination limits remain
browser/filesystem-dependent. Firefox's `uniquify` policy handles collisions;
names are never normalized or transliterated by the extension. A future native
backend must provide filesystem-specific validation.
