# Handoff: remaining work and merge checklist

Branch: `wl21st/explain-download-skip-reasons` (PR #27 against `master`).
Last full run before this commit: typecheck clean, lint clean, `npm test` 393 pass, 0 fail, 0 todo.

## OpenSpec changes (all validate; none archived)

| Change | Code | Tasks | Still open |
| --- | --- | --- | --- |
| `p1-2026-12-25-serialize-direct-storage-open` | fixed | 6/6 | None. `verifyHostChecksum` still bypasses the task's flush-before-remove chain (see open bugs). |
| `p1-2026-12-25-bound-native-host-requests` | fixed | 8/8 | 30 s and 10 min bounds are unmeasured guesses. A timed-out pause ends the task `failed`, not `paused`; decide if that is acceptable. Task-level resume after a timeout is tested only at storage level. |
| `p2-2026-12-25-keep-queue-limits-on-save-failure` | fixed | 6/7 | 2.3: the options page has no DOM harness, so the save-failure message is untested in a browser. |
| `p2-2026-12-25-fix-webpage-menu-rebuild-visibility` | fixed | 6/6 | None known. Browser check of the menu mode switch is still advisable. |
| `p2-2026-12-25-guard-removed-task-history-status` | no code change (decision: keep `downloaded`) | 5/5 | Archive when ready. The spec delta adds a requirement that the main spec does not yet have. |

## Open bugs, not fixed

- **Checksum-only host sessions** can outlive their task. Low to medium. No change exists yet.
- **Panel `enableTaskSelection`** has a static init race and no runtime listener. Low. No change exists yet.
- **Explicit `openForTransfer` with options** silently ignores the options when the transfer is already open. Untested.
- **`finalizeToDisk`** reads `isOpen` before its validation step. Review note, not changed.
- **`verifyHostChecksum` ordering:** the storage race is serialized, but the task-level ordering around checksum search is unchanged.
- **Split `taskUuid`:** prevented by the task lock in practice, not enforced in storage.

## Resolved during review

- **A 10-minute `verifyChecksum` blocking pause or remove:** it does not. `verifyHostChecksum` enters the transfer section only for `openForTransfer`. The long `client.verifyChecksum` call runs outside the section, so abort and reset do not wait for it. Not checked at runtime: whether an abort during a running checksum cleanly fails that request.

## Not run

- Firefox smoke tests (`tests/firefox-*.py`) and perf tests (`tests/perf/`).
- Native host on Windows and Linux. All verification was on macOS.

## Before merge

1. **Scope:** this branch now carries fixes unrelated to PR #27's title ("Explain download skip reasons and allow per-entry override"). Consider splitting them into their own PR.
2. **Browser check:** run the webpage menu mode switch, visibility toggle, and queue-limit edits in Firefox, including a rejected save.
3. **Timeout bounds:** confirm no quick command (`openTask`, `checkpoint`, `validateDestination`, `ping`, `resolveSystemDownloads`) legitimately exceeds 30 s, including after the laptop wakes from sleep.
4. **Pause UX:** decide whether a pause that hits a stalled helper should end `failed` (current) or `paused`.
5. **Smoke tests:** run the Firefox smoke and perf tests, which have not been run.
6. **Release:** no `release` label is set, so the AGENTS.md version and CHANGELOG checks do not apply. Add the label only if this PR is meant to ship as a release.
