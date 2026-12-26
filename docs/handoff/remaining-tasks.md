# Handoff: remaining work and merge checklist

Branch: `wl21st/explain-download-skip-reasons` (PR #27 against `master`).

## Verification status (final tree)

- `npm run typecheck`, `npm run lint`: clean.
- `npm test`: 393 pass, 0 fail, 0 todo.
- Firefox smoke (`uv run --with selenium`, macOS, Firefox 162):
  - `firefox-option-click-download-smoke.py`: pass
  - `firefox-filename-smoke.py`: pass
  - `firefox-edit-dialog-smoke.py`: pass
  - `firefox-panel-selection-smoke.py`: pass
- Perf `tests/perf/firefox-direct-pipeline.py`: 96 MiB in 0.844 s, baseline 0.820 s (within noise).

### Smoke failures found and fixed (test expectations, not product code)

- **Option-click duplicate status:** PR #27 appends the skip reasons to "Download skipped". The smoke compared the whole text. It now compares the first line.
- **Option-click mutated link:** commit `c14858f` (#22) keeps the original incoming URL instead of collapsing repeated query suffixes. The smoke still expected the collapsed URL. It now expects the preserved URL.
- **Filename smoke:** new tasks default to `DirectFile`, which never calls `browser.downloads`. The smoke tests the browser-download path, so its tasks now pin `storageAPI: 'SegmentedFile'`.

All three smokes were failing on the PR's parent commit before this session. The option-click smoke also failed on `master`; I did not check the filename smoke on `master`.

### Coverage gap

No Firefox smoke exercises the queue-limit options page or the webpage menu mode switch. Both are covered by unit tests only. A save failure is hard to trigger in a real browser without injecting a storage error.

## Fixed in this pass

- `DirectFileChunkStorage.finalizeToDisk`: the `isOpen` check and destination validation now run inside the transfer section, so they can't interleave with `openForTransfer`. Low impact; consistency fix.

## OpenSpec changes (all validate; none archived)

| Change | Code | Tasks | Still open |
| --- | --- | --- | --- |
| `p1-2026-12-25-serialize-direct-storage-open` | fixed | 6/6 | None in the change. See open items 4 and 5. |
| `p1-2026-12-25-bound-native-host-requests` | fixed | 8/8 | See open items 1 and 2. |
| `p2-2026-12-25-keep-queue-limits-on-save-failure` | fixed | 6/7 | 2.3: no DOM or browser check for the save-failure message. |
| `p2-2026-12-25-fix-webpage-menu-rebuild-visibility` | fixed | 6/6 | No browser check of the mode switch. |
| `p2-2026-12-25-guard-removed-task-history-status` | no code change (decision: keep `downloaded`) | 5/5 | Archive when ready. The spec delta adds a requirement the main spec does not have yet. |

## Items to check, with context

1. **Pause during a stalled helper ends `failed`, not `paused`.**
   - Context: `MultithreadedTask.pause()` sends any cleanup error (`persist` then `abortTransfer`) to `fail()`. A checkpoint timeout therefore ends the task as `failed` with "Native helper stopped responding during checkpoint." The checkpoint is kept and the task can resume.
   - Decide: keep `failed` (current, explicit) or make a timed-out pause end `paused`.

2. **Timeout values are unmeasured.**
   - Context: quick requests (`openTask`, `checkpoint`, `validateDestination`, `ping`, `resolveSystemDownloads`) are bounded at 30 s. `verifyChecksum` and `finalizeTask` are bounded at 10 min. The 10 min was a ceiling chosen for hashing or finalizing large files on slow disks. I did not measure it, and I don't know the largest file size users download.
   - Check: time a large file on the slowest realistic destination, and time a checkpoint on a loaded disk. Also check that a laptop waking from sleep doesn't trip a 30 s timer on a healthy helper.

3. **Checksum-only host session can outlive its task.**
   - Context: the filename-search checksum path calls `verifyHostChecksum`, which calls `openForTransfer`. That opens a host session. Nothing on that path closes it. The session lasts until the task finalizes or aborts, or the helper disconnects.
   - Check: whether an open host session holds a file handle that matters on macOS or Windows, for example locking the partial file. Low to medium severity. No change exists yet.

4. **`verifyHostChecksum` bypasses the task's flush-before-remove chain.**
   - Context: the storage-level race is serialized now. The task-level ordering is unchanged. A checksum search that runs during removal can still open a session after cleanup has run.
   - Check: whether a checksum search can run on a task that is being removed. This may need the task to own the checksum call.

5. **Explicit `openForTransfer` ignores options when already open.**
   - Context: `openLocked` returns early when the transfer is already open, so `isResume` and `expectedTotalSize` are not checked. Untested.
   - Check: whether a caller can pass a different `expectedTotalSize` to an open transfer. If not, document it and leave it.

6. **Split `taskUuid` is prevented only by the task lock.**
   - Context: two storage objects can share a task id. The storage layer does not enforce uniqueness.
   - Check: keep as is unless a second caller appears.

7. **Panel `enableTaskSelection` initializes once, with no runtime listener.**
   - Context: no Options control sets it, and the default is `true`. The static `initialization` is never awaited, so on first paint the selection state can be stale until it resolves.
   - Impact: transient. Low. Not fixed.

8. **Removed-task history decision.**
   - Context: a removal during the final commit of a published file keeps the row `downloaded`, which matches the file on disk. The main `download-history` spec still says a removed incomplete task becomes `failed`, without covering this case. The change's delta adds the clarification.
   - Check: archive the change to sync the spec.

9. **No browser check for the queue-limit save-failure message or the webpage menu mode switch.**
   - Context: unit tests cover both. The options-page wiring for the save-failure message is typecheck-only.
   - Check: a manual Firefox run, or a new smoke script. Writing one is possible but needs an injected storage failure.

## Before merge

1. **Scope:** this branch carries fixes beyond PR #27's title. Decided to keep them in this PR.
2. **Browser check:** the four smokes and the perf run pass. Item 9 is the gap.
3. **Timeout bounds:** item 2.
4. **Pause UX:** item 1.
5. **Release:** no `release` label is set, so the AGENTS.md version and CHANGELOG checks do not apply. Add the label only if this PR is meant to ship as a release.
