# Tasks

## 1. Runtime command boundaries

- [ ] 1.1 Define command tables with allowed senders and runtime argument validation for task and settings operations. Verify a valid current caller, unrecognized commands, denied sender contexts, and malformed arguments without state changes.
- [ ] 1.2 Verify extension-to-helper command and response schemas at their boundaries, reusing host protocol validation. Test typed errors and rejection of inconsistent reply shapes.

## 2. Record migrations and durable writes

- [ ] 2.1 Version and validate task records before initialization, including legacy numeric options and backend-specific destination data. Verify repeatable migration and per-record isolation with mixed valid, old, and malformed fixtures.
- [ ] 2.2 Make recovery-critical IndexedDB writes await transaction completion with explicit ownership. Verify abort after request success and ordered competing task writes.
- [ ] 2.3 Order legacy migration so the new task record commits before original segment cleanup. Verify transaction abort retains the source task and retries or restart can reconcile prepared destination data without another copy.
