# Handoff: remaining work and merge checklist

Branch: `wl21st/explain-download-skip-reasons` (PR #27 against `master`).

## Verification status

- `npm run typecheck`, `npm run lint`: clean.
- `npm test`: 394 pass, 0 fail.
- Firefox smokes (`uv run --with selenium python tests/<name>.py` after `npm run build`, macOS, Firefox 162):
  - `firefox-option-click-download-smoke.py`: pass
  - `firefox-filename-smoke.py`: pass
  - `firefox-edit-dialog-smoke.py`: pass
  - `firefox-panel-selection-smoke.py`: pass
  - `firefox-queue-limit-save-failure-smoke.py`: pass (new)
  - `firefox-webpage-menu-smoke.py`: pass (new)
- Perf `tests/perf/firefox-direct-pipeline.py`: 96 MiB in 0.844 s, baseline 0.820 s (within noise).

### Smoke expectations fixed (test expectations, not product code)

- **Option-click duplicate status:** PR #27 appends the skip reasons to "Download skipped". The smoke compares the first line.
- **Option-click mutated link:** commit `c14858f` (#22) keeps the incoming URL instead of collapsing repeated query suffixes. The smoke expects the preserved URL.
- **Filename smoke:** new tasks default to `DirectFile`, which never calls `browser.downloads`. The smoke pins `storageAPI: 'SegmentedFile'` to test the browser-download path.

### New smokes

- **Queue-limit save failure:** `browser.storage.local.set` is overridden on the options page to reject. The global limit and host rule both show the save-failure message, the input reverts, storage is unchanged, and a valid save after restoring `set` persists.
- **Webpage menu:** a background harness wraps `browser.menus.create/update/remove`. The options page switches to submenu and back, then toggles the link checkbox. The log shows the parent/top-level swap, children under the parent, and `update(..., {visible})` for hide and show.

## Fixed in this pass

- **Pause during a stalled helper ends `failed`.** `DirectFileChunkStorage.persist()` returned silently once the storage had a terminal error. A pause whose checkpoint queued behind a timed-out pump checkpoint therefore saw no error and left the task `paused`. `persist()` now rethrows the stored terminal error, so `pause()` reaches `fail()`.
- **Task-level resume test** (`tests/integration/direct-task-lifecycle.test.ts`): a 1 MiB download is paused with its pause checkpoint dropped. The task reaches `failed` after the 15 s quick bound, restarts, completes with the exact payload, and does not request from byte 0.
- **Timeouts** in `DEFAULT_NATIVE_HOST_TIMEOUTS` are now quick 15 s and long 5 min. The long bound covers `verifyChecksum` and `finalizeTask`. `pickFolder` stays unbounded. OpenSpec artifacts for `p1-2026-12-25-bound-native-host-requests` are updated to match.
- **History change archived:** `p2-2026-12-25-guard-removed-task-history-status` is archived and its requirement is in `openspec/specs/download-history/spec.md`.
- **`finalizeToDisk`:** the `isOpen` check and destination validation run inside the transfer section. Low impact; consistency fix.

## OpenSpec changes

| Change | Status | Tasks | Still open |
| --- | --- | --- | --- |
| `p1-2026-12-25-serialize-direct-storage-open` | archived | 6/6 | Items 3 to 5 below. |
| `p1-2026-12-25-bound-native-host-requests` | archived | 8/8 | Item 1 (wording) and item 2. |
| `p2-2026-12-25-keep-queue-limits-on-save-failure` | archived | 7/7 | None. Browser smoke added. |
| `p2-2026-12-25-fix-webpage-menu-rebuild-visibility` | archived | 6/6 | None. Browser smoke added. |
| `p2-2026-12-25-guard-removed-task-history-status` | archived | 5/5 | None. |
| `p2-2026-12-25-explain-download-skip-reasons` | not archived | complete | This PR's own change. Archive before or after merge. |

Archived folders are under `openspec/changes/archive/2026-12-26-*`. The earlier `2026-12-25-*` folders are the previous archives.

## Items to check, with context

1. **Pause timing and error wording during a stalled helper.**
   - Context: with a stalled helper, pause waits for the stalled checkpoint to time out (15 s) before it ends the task `failed`. The checkpoint is kept and the task resumes from it. The stored error is usually "Native helper connection closed", not "stopped responding", because the disconnect is recorded first.
   - Check: whether a 15 s delay before `failed` is acceptable UX, and whether the error text should be unified.

2. **Timeout values are unmeasured.**
   - Context: quick requests (`openTask`, `checkpoint`, `validateDestination`, `ping`, `resolveSystemDownloads`) are bounded at 15 s. `verifyChecksum` and `finalizeTask` are bounded at 5 min. Checksum verification is off by default: `verifyChecksum` returns early without a task checksum, so `finalizeTask` is the only default caller of the long bound. The 5 min value is a guess, not a measurement.
   - Check: time a large file on the slowest realistic destination, and time a checkpoint on a loaded disk. Also check that a laptop waking from sleep doesn't trip the 15 s timer on a healthy helper. If a large finalize can exceed 5 min, raise the long bound or make it size-aware.

3. **Checksum-only host session can outlive its task.**
   - Context: the filename-search checksum path calls `verifyHostChecksum`, which calls `openForTransfer`. That opens a host session. Nothing on that path closes it. The session lasts until the task finalizes or aborts, or the helper disconnects.
   - Check: whether an open host session holds a file handle that matters on macOS or Windows, for example locking the partial file. Low to medium severity. No change yet.

4. **`verifyHostChecksum` bypasses the task's flush-before-remove chain.**
   - Context: the storage-level race is serialized now. The task-level ordering is unchanged. A checksum search that runs during removal can still open a session after cleanup has run.
   - Check: whether a checksum search can run on a task that is being removed. This may need the task to own the checksum call.

5. **Explicit `openForTransfer` ignores options when already open.**
   - Context: `openLocked` returns early when the transfer is already open, so `isResume` and `expectedTotalSize` are not checked.
   - Check: whether a caller can pass a different `expectedTotalSize` to an open transfer. If not, document it and leave it.

6. **Split `taskUuid` is prevented only by the task lock.**
   - Context: two storage objects can share a task id. The storage layer does not enforce uniqueness.
   - Check: keep as is unless a second caller appears.

7. **Panel `enableTaskSelection` initializes once, with no runtime listener.**
   - Context: no Options control sets it, and the default is `true`. The static `initialization` is never awaited, so on first paint the selection state can be stale until it resolves.
   - Impact: transient. Low. Not fixed.

## Before merge

1. **Scope:** this branch carries fixes beyond PR #27's title. Decided to keep them in this PR.
2. **Browser checks:** all six smokes and the perf run pass.
3. **Timeout bounds:** item 2.
4. **Pause UX:** item 1.
5. **Archive:** the four handoff changes are archived. `p2-2026-12-25-explain-download-skip-reasons` is still unarchived.
6. **Release:** no `release` label is set, so the AGENTS.md version and CHANGELOG checks do not apply. Add the label only if this PR is meant to ship as a release.
