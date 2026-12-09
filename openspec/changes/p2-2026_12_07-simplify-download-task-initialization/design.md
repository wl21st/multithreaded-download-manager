# Design

## Context

See `proposal.md`. `MultithreadedTask.init` in `src/background/multithreaded-task.ts` currently performs default setting assignment, storage backend selection and initialization, direct-storage destination setup, completed/restored chunk reconstruction, legacy storage transition decisions, and restart queue intent selection. This method owns instance state and order-sensitive startup behavior.

## Goals / Non-Goals

**Goals:** Make each initialization phase independently readable and testable while retaining `MultithreadedTask` as the task-state owner.

**Non-Goals:** Rework task state transitions, queue scheduling, storage backends, persisted data, or error-recovery behavior. Do not address unrelated high-complexity functions in the same change.

## Decisions

- Capture characterization tests for new tasks, completed/restored tasks, resumable segmented storage, legacy staged data, unsupported storage, and queued startup before moving code.
- Extract phases in the order they currently execute: defaults/backend selection and initialization; direct-storage destination/publication setup; completed or resumable chunk reconstruction; legacy-transition gating; restart intent and error publication.
- Keep stateful work as focused private methods on `MultithreadedTask` where it needs instance fields. Use pure helpers only for decisions or calculations that can be expressed without mutating task state. Avoid a new orchestration object unless extraction demonstrates that state ownership can be made clearer.
- Preserve call ordering, state writes, queue-order handling, awaited operations, and fire-and-forget behavior exactly. Review the diff as a behavior-preserving move rather than an opportunity to simplify edge-case conditions.

## Risks / Trade-offs

- [Extracted methods hide ordering dependencies] → Name each phase by its lifecycle responsibility and keep the top-level initializer as a short, ordered sequence.
- [Tests may not cover every restored-data variant] → Add focused characterization cases before extraction and run the existing restoration and lifecycle integration suites after each phase is moved.
- [Overlap with `make-download-task-lifecycle-reliable`] → Keep this change behavior-neutral and coordinate any edits to the same method with that in-progress change before applying both.

## Migration Plan

No migration is required. This is a source-only refactor with no persisted-format or runtime contract changes; revert the moved methods if behavior-equivalence tests fail.
