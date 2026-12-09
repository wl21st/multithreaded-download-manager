# Tasks

## 1. Characterize current initialization behavior

- [ ] 1.1 Add focused tests for new tasks, completed/restored tasks, resumable segmented storage, legacy staged data, unsupported storage, and queued startup; verify assertions capture current state and queue-order outcomes.

## 2. Extract initialization phases

- [ ] 2.1 Extract backend selection and initialization into a focused phase; verify storage selection, DirectFile defaulting, and unsupported-backend behavior remain unchanged.
- [ ] 2.2 Extract destination/publication setup and restored chunk reconstruction; verify direct-file acknowledgement, completed tasks, and resumable legacy storage tests pass.
- [ ] 2.3 Extract legacy-transition gating and restart-intent/error publication; verify legacy tasks remain blocked from auto-start when staged data requires migration and queued tasks retain their saved order.

## 3. Integration verification

- [ ] 3.1 Run the task lifecycle and queue restoration integration tests, then `npm run check`; verify initialization outcomes and persisted task data remain unchanged.
