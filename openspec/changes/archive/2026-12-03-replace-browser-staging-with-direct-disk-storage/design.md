# Design

## Context

See [proposal.md](proposal.md) for motivation and [direct-file-storage/spec.md](specs/direct-file-storage/spec.md) and [download-destination/spec.md](specs/download-destination/spec.md) for required behavior.

The extension targets Firefox MV2 (`strict_min_version: '67.0'`, extension ID `multithreaded-download-manager@qw.linux-2g64.local`) with zero runtime npm dependencies (`npm audit --audit-level=moderate` is enforced in CI) and a TypeScript + Node 22 `node --test` suite. Today, `ChunkStorage` (`SegmentedFileChunkStorage` and `MutableFileChunkStorage` in `src/background/chunk-storage.ts`) stages every downloaded byte in IndexedDB before `MultithreadedTask.finalizeFile()` (`src/background/multithreaded-task.ts`) constructs an in-memory `File` / `Blob` URL and delegates export to `browser.downloads.download()`. `Task` clears `fileAccessId` on browser restart (`src/background/task.ts`), leaving post-restart file actions unavailable, and `MultithreadedTask` drains `Connection` (`StreamsConnection` / `StreamFilterConnection`) on a 1-second timer without byte-bounded backpressure.

Sibling proposals (`make-download-task-lifecycle-reliable` and `validate-runtime-messages-and-persisted-state`) cover broader lifecycle and RPC hardening. This design includes the minimum versioned native protocol checks, durable checkpoint guarantees, and explicit error ownership needed to replace browser staging safely.

## Goals / Non-Goals

**Goals:**
- Provide direct-to-disk random-access writes on macOS, Linux, and Windows via a zero-dependency Node.js Firefox Native Messaging helper.
- Support global explicit-folder and OS Downloads destination modes with pre-transfer mount/writability validation, immutable per-task destination assignment, and strict path confinement.
- Enforce byte-bounded backpressure across network readers, native messaging transport, and pending disk writes.
- Persist atomic, verifiable resume checkpoints alongside a single `.part` payload file on the destination filesystem.
- Verify checksums via bounded host-side streaming reads and finalize via same-filesystem operations without a full payload copy.
- Provide persistent completed-file actions (`openFile`, `openContainingFolder`, `deleteFile`) independent of Firefox download IDs, plus a cross-platform CLI installer and in-extension setup/health UI.
- Preserve legacy IndexedDB tasks read-only at upgrade and offer explicit user-initiated migration or fresh restart.

**Non-Goals:**
- Compiled Go/Rust companion binaries or privileged system-wide installers.
- Firefox for Android native helper support (Android is desktop-excluded for native messaging and reports helper-unavailable cleanly).
- Full rewrite of extension RPC or task state machines owned by sibling P1/P2 proposals.
- Silent fallback to IndexedDB staging or silent relocation of existing user files.

## Decisions

### 1. Firefox Native Messaging Helper in Zero-Dependency Node.js
Add the `nativeMessaging` permission to `src/manifest.cson` and communicate with a companion host named `multithreaded_download_manager_host` (`allowed_extensions: ["multithreaded-download-manager@qw.linux-2g64.local"]`). Implement the host under `native-host/` using Node.js 18+ stdlib modules only (`node:fs/promises`, `node:fs`, `node:crypto`, `node:path`, `node:os`, `node:child_process`).
- *Alternatives considered:* Compiled Go or Rust binaries (adds cross-compilation and release artifact complexity), Python 3 (inconsistent availability and PATH resolution on Windows), or a local HTTP daemon (weaker process lifecycle binding and local auth surface than Firefox Native Messaging).

### 2. Versioned Protocol & Typed Errors
Use Firefox Native Messaging standard 32-bit little-endian length-prefixed UTF-8 JSON framing over stdin/stdout with `protocolVersion: 1`, `reqId` correlation, an explicit command allowlist (`ping`, `resolveSystemDownloads`, `pickFolder`, `validateDestination`, `openTask`, `writeChunk`, `checkpoint`, `verifyChecksum`, `finalizeTask`, `abortTask`, `cleanupTask`, `openFile`, `revealFile`, `deleteFile`), and runtime argument validation on both extension and host sides. Frame headers MUST encode and decode exact UTF-8 byte lengths (`Buffer.byteLength(json, 'utf8')`, never JavaScript UTF-16 `.length`) and assemble complete byte frames before UTF-8 decoding, rejecting lone UTF-16 surrogates and NUL bytes in path strings. Cap raw payload write frames at `256 KiB` (~`342 KiB` base64), keeping every message well under Firefox's 1 MiB Native Messaging limit. Return structured typed errors (`DISK_FULL`, `VOLUME_UNAVAILABLE`, `PERMISSION_DENIED`, `HELPER_UNAVAILABLE`, `HELPER_DISCONNECTED`, `PROTOCOL_MISMATCH`, `PATH_CONFINEMENT`, `CROSS_DEVICE_FINALIZE`, `FILENAME_INVALID`, `CONFLICT`, `RECOVERY_MISMATCH`, `CHECKSUM_MISMATCH`, `FILE_NOT_FOUND`, `PICKER_UNAVAILABLE`, `IO_ERROR`).
- *Alternatives considered:* Unversioned ad-hoc RPC or larger base64 payloads near 1 MiB (risks silent Firefox port disconnects and brittle error string matching).

### 3. Global Destination Configuration & Pre-Transfer Validation
Add global settings `destinationMode: 'systemDownloads' | 'explicitFolder'` (default `'systemDownloads'`), `destinationPath: string`, and `destinationSubfolder: string`.
- `systemDownloads` resolves the OS Downloads directory in the helper using UTF-8-safe OS reads: macOS `~/Downloads`; Linux `XDG_DOWNLOAD_DIR` from UTF-8 `user-dirs.dirs` or existing `~/Downloads`; Windows `HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders\{374DE290-123F-4565-9164-39C4925E467B}` (queried with UTF-8 console encoding) or existing `%USERPROFILE%\Downloads`. Resolution failure requires the user to configure an explicit folder rather than falling back silently, and the UI explicitly distinguishes the OS Downloads folder from Firefox's independent download folder setting.
- `explicitFolder` uses a primary **"Choose Folder…"** native OS system folder picker backed by the helper's `pickFolder` command with UTF-8 output (macOS `osascript` `choose folder` under a UTF-8 locale env, Windows PowerShell `FolderBrowserDialog` via `-EncodedCommand` UTF-16LE Base64 with `[Console]::OutputEncoding = [Text.Encoding]::UTF8`, Linux `zenity --file-selection --directory` / `kdialog --getexistingdirectory` as UTF-8, returning `{ cancelled: true }` on user cancel or `PICKER_UNAVAILABLE` if no desktop picker binary exists) alongside an editable absolute-path field as fallback (e.g., headless Linux or direct path entry). Empty, relative, or invalid explicit base paths are rejected without sanitizing them into another location.
- Optional `destinationSubfolder` allows **both** relative and absolute values:
  - Empty → uses `<baseRoot>`.
  - Relative without `..` segments → resolves under `<baseRoot>` (`<baseRoot>/<subfolder>`), verified against symlink escapes outside `<baseRoot>`.
  - Absolute path **or** relative path containing `..` segments → resolved via `path.resolve(<baseRoot>, destinationSubfolder)` into a canonical **absolute path**, surfaced/normalized as that absolute target path in Options and task snapshots, and validated with the exact same mount-safe existence and real writability probe as an explicit destination root.
- **Mount-safety & writability invariant:** `validateDestination` runs both on selection/edit in Options and before every transfer. The helper requires the resolved destination root to already exist as a directory (it MUST NEVER `mkdir -p` the configured/promoted destination root itself, preventing substitute directory creation on a parent filesystem when an external drive is unmounted) and performs a **real writability probe** (atomic `O_CREAT | O_EXCL` temp probe file create + unlink inside the directory to catch read-only mounts, macOS privacy/TCC restrictions, and Windows ACLs that `fs.access` alone misses).
- Each task persists an immutable `destination` snapshot (`mode`, `rootPath`, `subfolder`, `deviceId`, `taskUuid`, `partialRelPath`, `metaRelPath`) so subsequent global setting changes apply only to new tasks.
- *Alternatives considered:* Browser `<input webkitdirectory>` (WebExtensions cannot read real absolute filesystem paths), `fs.access` alone (misses read-only mounts/TCC/ACL failures), rejecting `..` or absolute paths in the user's global subfolder field instead of normalizing them to a validated absolute path, auto-creating missing destination roots, or reading Firefox's download folder preference (violates mount safety and conflates browser settings with native storage).

### 4. On-Disk Partial Layout, Path Confinement & Same-FS Finalization
Store active partial bytes and sidecar metadata inside `<destinationRoot>/.mdm-partial/<taskUuid>.part` and `<taskUuid>.meta.json` (created only after validating `<destinationRoot>`). Enforce strict relative path confinement on per-task `filename` / `filenameTemplate` paths relative to the task's resolved `destination.rootPath` in both the extension and host: reject absolute overrides (`/`, `C:\`, `\\server\share`), `..` segments, NUL bytes, lone UTF-16 surrogates, and symlink redirection outside `realpath(destinationRoot)` by walking path components with `lstat`/`realpath` (using NFC/NFD- and case-normalized comparisons only for confinement verification on macOS/Windows while preserving exact stored/displayed Unicode names).
Preserve valid Unicode/UTF-8 paths (CJK, combining marks, `U+3000`, astral-plane emoji) without transliteration or lossy normalization; enforce POSIX component byte limits (`<= 255` UTF-8 bytes, keeping collision-suffix headroom) and Windows UTF-16 code-unit limits on grapheme boundaries (reusing `src/background/filename.ts` policy where applicable).
At completion:
1. Verify contiguous coverage across `[0, totalSize)` and `stat.size === totalSize`.
2. Compute SHA-1 / SHA-256 in the helper using bounded `1 MiB` streaming reads.
3. Validate confined target directory creation, verify same-device identity (`stat.dev` / volume root matching `.part`), and select a collision-free path (`name`, `name (1).ext`, ...) without overwriting existing files.
4. Publish via same-filesystem non-overwriting link+unlink (`fs.link` + `fs.unlink` on POSIX where supported; `O_CREAT|O_EXCL` reservation probe + same-FS `rename` fallback on filesystems without hardlinks such as exFAT/FAT32), failing with `CROSS_DEVICE_FINALIZE` on `EXDEV` rather than copying across filesystems. `fsync` the target directory on POSIX and delete `.meta.json`. Retain `.part` and `.meta.json` on checksum mismatch or finalization failure (preserving `finalizationReady: true` once checksum succeeds so filename edits retry finalization without re-downloading).
- *Alternatives considered:* Unconfined path joins or `fs.copyFile` fallback on `EXDEV` (risks traversal/overwrites and double disk allocation).

### 5. Bounded Buffering & End-to-End Backpressure
Enforce explicit per-task and per-connection memory bounds:
- Write frame size cap: `256 KiB`
- Per-task in-flight native write window: `4 MiB` / `16` concurrent frames
- Per-connection read buffer cap: `2 MiB`
- Per-task total buffered bytes (queued + in-flight): `8 MiB`

Gate `StreamsConnection` (`reader.read()`) and `StreamFilterConnection` (`filter.suspend()` / `filter.resume()`) against high/low watermarks (suspend at cap, resume at 50%), and replace timer-only 1-second draining in `MultithreadedTask` with an event/credit-driven write pump when using direct storage.
- *Alternatives considered:* Unbounded `pendingData` arrays drained by a 1-second timer (causes multi-hundred-megabyte RAM growth under slow disk writes).

### 6. Durable Resume Checkpoints & Recovery Validation
Persist versioned `<taskUuid>.meta.json` (`schemaVersion: 1`, `taskUuid`, `taskId`, `destinationRoot`, `totalSize`, sorted coalesced `committedRanges: [offset, length][]`, `partialSize`, `updatedAt`). Checkpoint protocol:
1. Drain in-flight write frames for the checkpoint boundary.
2. `datasync` / `fsync` the `.part` file descriptor.
3. Write `<taskUuid>.meta.json.tmp`, `fsync` it, atomically `rename` over `<taskUuid>.meta.json`, and `fsync` `.mdm-partial` on POSIX.

Checkpoint every `4 MiB` committed or `2s`, on pause, on connection completion, and before finalization. On resume/reload, validate destination availability, regular non-symlink `.part`, schema/identity match in `.meta.json`, and `stat(.part).size >= maxCommittedEnd` (and `<= totalSize` when known). Mismatches fail with `RECOVERY_MISMATCH`, preserve partial/metadata evidence, and never zero-fill gaps or report completed.
- *Alternatives considered:* Storing byte ranges only in IndexedDB or overwriting `.meta.json` in place (causes torn checkpoints or drift between browser metadata and disk).

### 7. Explicit Failure Ownership & No Silent Fallback
New tasks default to `storageAPI: 'DirectFile'` and never fall back silently to `SegmentedFile` or `MutableFile`. Before creating HTTP connections in `MultithreadedTask.start()`, verify helper connectivity and `openTask` on the resolved/persisted destination so unavailable helpers or unmounted destinations fail before requesting payload bytes. Mid-transfer `DISK_FULL`, `VOLUME_UNAVAILABLE`, `PERMISSION_DENIED`, or port disconnect aborts active connections, rejects pending writes cleanly, reconciles UI/task progress to last durably committed ranges, and transitions the task to `failed` with an actionable error.
- *Alternatives considered:* Allowing automatic fallback to IndexedDB on helper error (reintroduces browser-storage exhaustion silently).

### 8. Persistent Completed Native File Actions
Persist `completedFilePath` on `TaskData` across browser restarts instead of relying on ephemeral `fileAccessId`. Route `openFile`, `openContainingFolder`, and `deleteFile` through `BackgroundRemote` to the helper:
- `openFile`: OS-native open (`open`, `xdg-open`, or Windows PowerShell `Start-Process` via `execFile` with `-EncodedCommand` and zero shell interpolation).
- `revealFile`: OS-native reveal (`open -R` on macOS, `explorer.exe /select,` on Windows, `dbus-send` `org.freedesktop.FileManager1.ShowItems` using `url.pathToFileURL(filePath).href` falling back to `xdg-open <parentDir>` on Linux).
- `deleteFile`: After user confirmation, verify the target is a regular file matching `completedFilePath` confined to `destination.rootPath` before unlinking.

`remove()` on a completed direct task deletes only task metadata and leaves the destination file intact; `remove()` on an incomplete direct task deletes `.mdm-partial/<taskUuid>.*`.
- *Alternatives considered:* Re-creating dummy `browser.downloads` records or calling `browser.downloads.open` (unavailable across restarts and unnecessary once native paths exist).

### 9. Cross-Platform Installer CLI & In-Extension Diagnostics
Provide `native-host/install.mjs` (`--install`, `--uninstall`, `--verify`, `--manifest-dir`) writing per-user Firefox Native Messaging manifests (`~/Library/Application Support/Mozilla/NativeMessagingHosts/` on macOS, `~/.mozilla/native-messaging-hosts/` on Linux, `%APPDATA%\Mozilla\NativeMessagingHosts\` + `HKCU\Software\Mozilla\NativeMessagingHosts\multithreaded_download_manager_host` on Windows) and generating a launcher wrapper (`.sh` / `.cmd`) embedding the absolute `process.execPath` recorded during installation so GUI-launched Firefox does not depend on shell `PATH`. Expose npm/Make helpers (`helper:install`, `helper:verify`, `helper:uninstall`) and add Options UI controls (mode selector, resolved OS Downloads display, **"Choose Folder…"** native picker button + editable explicit path input with live valid/writable verification status, subfolder, helper test/setup status) plus a Panel warning banner when the helper is unavailable.
- *Alternatives considered:* Requiring users to hand-edit JSON manifests and `PATH` shims (high setup error rate, especially on macOS GUI apps and Windows registry).

### 10. Explicit Legacy IndexedDB Task Transition
On startup, detect non-completed `SegmentedFile` / `MutableFile` tasks without destroying or automatically restarting them: mark `legacyTransitionState: 'pending'`, compute `legacyStagedBytes` read-only, force state to `paused`, and display their browser-storage location and disk-space requirement (free destination space `>=` staged/total bytes). Provide explicit per-task actions:
- `migrateLegacyTask`: Stream IndexedDB segments in `256 KiB` frames into `<destinationRoot>/.mdm-partial/<taskUuid>.part`, checkpoint durably, verify coverage/checksum if `finalizationReady` (finalizing directly if complete), switch task metadata to `DirectFile`, and clear legacy IndexedDB payload bytes **only** after durable disk commit. On any error, clean up only the newly created partial file and leave legacy bytes intact.
- `restartLegacyTaskDirect`: After confirmation, clear legacy bytes and reset the task onto `DirectFile`.
- `finishLegacyExport`: Available when `finalizationReady` is already true to complete the legacy `browser.downloads` export without re-downloading.
- *Alternatives considered:* Auto-migrating or discarding paused IndexedDB tasks on upgrade (violates explicit space disclosure and user consent).

## Risks / Trade-offs

- [GUI-launched Firefox lacks Node on `PATH` (especially macOS/Windows)] → Embed absolute `process.execPath` inside the generated `.sh`/`.cmd` launcher wrapper during `native-host/install.mjs --install` and validate with `--verify`.
- [Filesystems without hardlinks (exFAT/FAT32) reject `fs.link`] → Fall back to `O_CREAT | O_EXCL` reservation + same-filesystem `rename`, verifying same device and explicitly failing with `CROSS_DEVICE_FINALIZE` on `EXDEV`.
- [Unmounted external volume triggers directory creation on root drive] → Never `mkdir -p` the configured `destinationRoot`; require it to exist and be writable before creating `.mdm-partial/` or subdirectories.
- [Firefox Native Messaging 1 MiB message limit] → Cap write payload chunks at `256 KiB` (~`342 KiB` base64 JSON) and pipeline up to `16` frames (`4 MiB` window).
- [`StreamFilter` vs `Streams` backpressure differences] → Gate `StreamsConnection` via `reader.read()` pacing and `StreamFilterConnection` via `filter.suspend()`/`filter.resume()` with strict `2 MiB` connection caps.
- [Crash during write leaves `.part` ahead of `.meta.json`] → Always `datasync` `.part` before atomically renaming `.meta.json.tmp`; resume only from checkpointed ranges and re-download any uncheckpointed tail.
- [Linux environments lacking `zenity`/`kdialog` cannot open a native folder dialog] → Return `PICKER_UNAVAILABLE` cleanly and fall back to the validated editable absolute-path input.
- [Breaking upgrade before helper installation] → Surface clear setup instructions in Options and Panel, block new direct downloads before HTTP transfer rather than falling back to IndexedDB, and keep legacy staged bytes intact.

## Migration Plan

1. Release the extension update containing `nativeMessaging` permission, direct-storage default for new tasks, helper diagnostics UI, and non-destructive legacy detection.
2. Users install the companion host once via `node native-host/install.mjs --install` (or `npm run helper:install`) and verify status in Extension Options.
3. Existing completed tasks retain their metadata; existing paused/failed IndexedDB tasks remain preserved until the user triggers **Migrate to Direct Storage**, **Restart on Direct Storage**, **Finish Legacy Export** (when `finalizationReady`), or **Remove**.
4. **Rollback:** Reverting the extension preserves unmigrated IndexedDB tasks and any completed native files on disk. Tasks already converted to `.part`/`.meta.json` remain intact on the destination filesystem and can be resumed if direct storage is re-enabled or removed manually.
