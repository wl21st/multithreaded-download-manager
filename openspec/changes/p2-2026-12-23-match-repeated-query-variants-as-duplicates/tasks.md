# Tasks

## 1. Normalized URL matching keys

- [ ] 1.1 Extract a pure, non-logging `collapseRepeatedQuerySuffixes` from `RepeatedQueryUrlSanitizer`; verify tests U1–U3 and that existing sanitizer tests pass unchanged
- [ ] 1.2 Add a `normalizeRepeatedQuery` option to `getURLMatchingKey`/`getTaskURLMatchingKeys` (default false); verify tests C1–C6

## 2. Admission guard and retained tasks

- [ ] 2.1 Add the optional `normalizeRepeatedQuery` provider to `DuplicateUrlGuard`, applied to candidate, snapshot, and in-flight keys and forwarded as `{ normalized }` to `findBlockingStatus`; verify tests G1–G9
- [ ] 2.2 Wire the provider in `src/background/task.ts` to `S.normalizeRepeatedQueryUrls !== false`, and forward `normalized` in the `findBlockingStatus` adapter; verify tests I1–I6 and M1–M2
- [ ] 2.3 Stop rewriting incoming URLs in `src/background/task.ts` (`admitTasks`, `isDuplicateUrl`, `editDataAdmitted`) and `src/background/monitor.ts`, and ensure `TaskData.submittedUrl` is always populated with and preserves the raw original incoming URL (and `TaskData.url` starts as that same raw URL for `MultithreadedTask.createConnection` downloads and pause/resume) in both modes; verify tests I4, I7, and R5

## 3. Persistent history

- [ ] 3.1 Add the `normalizedUrlKey`/`normalizedFinalUrlKey` fields and `by_normalizedUrlKey_status`/`by_normalizedFinalUrlKey_status` indexes, and fill them in `toStoredRecord`, `buildRecordFromTask`, the task-sync URL patch, and the CSV import builder; verify tests H1–H4 and H9
- [ ] 3.2 Bump `DOWNLOAD_HISTORY_DB_VERSION` to 3 with a cursor backfill; verify tests H5–H6 and revised test R2
- [ ] 3.3 Make `findBlockingHistoryStatus`/`hasDownloaded` use the normalized indexes when `normalized` is set; verify tests H7–H8 and H10

## 4. Docs and integration checks

- [ ] 4.1 Add a CHANGELOG `Unreleased` entry (symmetric normalized matching; history DB v3, which older builds can't open); verify the entry is present under `## [Unreleased]`
- [ ] 4.2 Run `npm run typecheck`, `npm run lint`, `npm test`, `npm run lint:ext`; verify all pass
- [ ] 4.3 Run `openspec validate p2-2026-12-23-match-repeated-query-variants-as-duplicates --strict`; verify it passes

## Test coverage

Legend: `S` = `https://a.com/dl?click=1` (single), `D` = `…?click=1?click=1` (double), `T` = `…?click=1?click=1?click=1` (triple). "Blocks" = duplicate.

### Sanitizer, pure helper — `tests/unit/repeated-query-url-sanitizer.test.ts` (new)

| ID | Input | Expected |
|---|---|---|
| U1 | `D`, `T`, `?id=42?submit=1?submit=1`, with `#frag` | collapsed URL and `removedRepeats` match `sanitize()`; logger never called |
| U2 | `?a?b?a`, `?click=1?click=2`, `?tag=a&tag=a`, nested `?next=https://x/f?a=1` | unchanged, 0 repeats |
| U3 | `ftp:`/`data:`/unparseable/whitespace-padded | same as `sanitize()` (untouched / trimmed) |

### Matching keys — `tests/unit/common.test.ts` (new)

| ID | Case | Expected |
|---|---|---|
| C1 | `getURLMatchingKey(D)` default | `…?click=1?click=1` (unchanged behavior) |
| C2 | `getURLMatchingKey(D/T, { normalizeRepeatedQuery: true })` | equals key of `S` |
| C3 | normalized + host case, `:443`, `#frag`, `%7E` | same as the existing normalization, then collapse |
| C4 | normalized `?a?b?a`, `&` repeats, `?click=1?click=2` | unchanged |
| C5 | `getTaskURLMatchingKeys({ submittedUrl: D, url: final D' }, normalized)` | two distinct normalized keys, deduped |
| C6 | normalized with submittedUrl `D` and url `S` | single key |

### Admission guard — `tests/unit/url-admission.test.ts` (new)

| ID | Stored | Incoming | Mode | Expected |
|---|---|---|---|---|
| G1 | active task `D` | `S` | ON | blocks (`transient-active`) |
| G2 | active task `S` | `T` | ON | blocks |
| G3 | active task `D` | `S` | OFF | admitted |
| G4 | active task `D` | `D` | OFF | blocks |
| G5 | in-flight `D` (concurrent `admitBatch`) | `S` | ON | second is `in-flight` duplicate |
| G6 | completed task `D`, history throws | `S` | ON | blocks (`completed-fallback`) |
| G7 | — | any | ON / OFF | `findBlockingStatus` receives `{ normalized: true/false }` and normalized/raw keys |
| G8 | provider toggled between calls | `S` vs task `D` | OFF→ON | admitted, then blocked |
| G9 | `excludeTaskId` of task `D` | `S` | ON | admitted (edit of self) |

### History store — `tests/unit/download-history.test.ts`

| ID | Case | Expected |
|---|---|---|
| H1 | `recordTaskCreated` with url `D` | `urlKey`=raw `D`, `normalizedUrlKey`=`S` key |
| H2 | redirected task submitted `D`, final `F?t=x?t=x` | `normalizedFinalUrlKey` = collapsed final; omitted when no distinct final |
| H3 | task-sync URL patch to `D` | both raw and normalized keys updated |
| H4 | CSV import of `D` | row has `normalizedUrlKey`=`S` key; re-import idempotent |
| H5 | seed v2 DB with rows `D` (downloaded), `F` final-compounded, plain `X` | after opening at v3, normalized fields backfilled; new indexes exist |
| H6 | seed v1 DB (no finalUrlKey index) | upgrades straight to v3 with all indexes and backfill |
| H7 | `findBlockingHistoryStatus([S], { normalized: true })` vs row `D` per blocking status | returns status; `failed` only → undefined; `excludeId` honored |
| H8 | `findBlockingHistoryStatus([S])` default vs row `D` | undefined (raw) |
| H9 | the index test iterating `DOWNLOAD_HISTORY_INDEXES` | covers the two new indexes automatically |
| H10 | `hasDownloaded(S, { normalized: true })` vs downloaded `D`; default → false | true / false |

### Background integration — `tests/integration/background-rpc.test.ts` (new)

| ID | Case | Expected |
|---|---|---|
| I1 | ON: seed history row `D` downloaded (simulated legacy), `createAdmitted(S)` | `duplicate`; no new history row |
| I2 | ON: restored task `D` via `Task.create(data, id)` paused; `createAdmitted(S)` and `isDuplicateUrl(S)` | duplicate / true; restored task URL still `D` |
| I3 | OFF: create `D`, then switch ON; `isDuplicateUrl(S)` | true (records written while OFF match after enabling) |
| I4 | ON: create `T` (stored as raw `T` with `normalizedUrlKey` = `S` key), switch OFF; `isDuplicateUrl(D)` / `isDuplicateUrl(T)` | false / true; task URL still `T` |
| I5 | ON: history `D` `failed` only; `createAdmitted(S)` | created |
| I6 | ON: `editTaskData(other, { url: S })` while restored task `D` active | `duplicate` |
| I7 | ON and OFF: create task with `D` | queue task has `submittedUrl === D` and initial `url === D` (used for download and pause/resume before redirect); history DB row has `url === D`, raw `urlKey`, and `normalizedUrlKey === S` key |

### Monitor — `tests/unit/monitor-and-locales.test.ts` (new)

| ID | Case | Expected |
|---|---|---|
| M1 | ON, `downloadDirectly`: existing queued task `D` (restored), monitored `S` | cancelled + duplicate notification, no new task |
| M2 | OFF, `downloadDirectly`: existing queued task `D`, monitored `S` | new task created with `S` |

### Existing tests that need revising

| ID | Test | Why it changes |
|---|---|---|
| R1 | `download-history.test.ts` › "creates the object store … all lean secondary indexes" | keeps passing because it iterates `DOWNLOAD_HISTORY_INDEXES`; add an assertion that the DB version is 3 |
| R2 | `download-history.test.ts` › "… and upgrades v1 databases" | currently checks the v1→v2 upgrade; must assert the v1→v3 upgrade, the new indexes, and the backfilled normalized keys |
| R3 | `url-admission.test.ts` › `historySource.findBlockingStatus` fake | must record `lookupOpts.normalized` so G7 can assert it; existing assertions unchanged |
| R4 | `background-rpc.test.ts` › "preserves repeated query suffixes … when normalization is off" | still valid (OFF: `isDuplicateUrl(S)` false); extend with I3 (switch ON → true) |
| R5 | `background-rpc.test.ts` › "sanitizes repeated-? query suffixes …" | update to assert the original incoming URL is preserved for download/task/history (`urlKey` = raw key) while `normalizedUrlKey` is collapsed and duplicate matching still blocks repeated-query variants |

Except for `R5` (which previously expected ingress URL sanitization when ON), no existing assertion changes its expected value. The bug direction (stored `D`, incoming `S`, ON) has no test today; I1–I3, G1, H7, and M1 add it.

## Workflow follow-up

- Archive `p2-2026-12-21-restore-click-mutated-link-href` before or together with this change.
