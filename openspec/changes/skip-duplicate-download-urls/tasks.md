# Tasks

## 1. Check URLs when adding tasks

- [x] 1.1 Record the submitted URL alongside the effective URL and derive a matching key from the submitted URL or the older record's stored URL. Verify fragment handling, distinct query strings, redirect persistence after reload, and explicit URL edits.
- [x] 1.2 Add a shared background admission check with a URL reservation during initialization. Verify that each retained state blocks a new submission, concurrent requests create at most one task, a failed creation releases its reservation, existing duplicate records restore, and a URL can be added after its last record is removed.

## 2. Report skips and handle caller outcomes

- [x] 2.1 Return structured outcomes to add dialogs and show a single localized Firefox notification for a submission with duplicates. Verify mixed, all-duplicate, and duplicate-free batches, notification failure, and the original item positions used by filename templates.
- [x] 2.2 Route direct webpage downloads, direct add-paused actions, and monitored automatic additions through the same admission and reporting logic. Verify that a skipped URL creates no manager task, produces one notification, and keeps the monitor's interception behavior.
- [x] 2.3 Apply manual conversion and automatic import cleanup only after the corresponding item is accepted. Verify that skipped and failed items keep their original Firefox downloads and history, and that accepted items still follow the existing cleanup policy.

## 3. Number native filename collisions

- [x] 3.1 Format native collision candidates as `_001` through `_999` in the existing publication loop. Update the native helper and direct end-to-end tests to cover the unsuffixed name, consecutive collisions, extensionless and long Unicode names, exhaustion, and preservation of existing bytes.
- [x] 3.2 Verify concurrent finalizations choose distinct paths and interrupted publication recovers the exact suffixed path. Confirm that the manager stores and displays the chosen name and legacy exports still request Firefox's `uniquify` behavior.

## 4. Verify integrated behavior

- [x] 4.1 Run `npm run check` and confirm a repeated URL is skipped before any new manager transfer while two different URLs with the same filename can both finish in the same destination.
