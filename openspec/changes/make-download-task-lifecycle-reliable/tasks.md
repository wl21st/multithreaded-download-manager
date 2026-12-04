# Tasks

## 1. Task operation ownership

- [ ] 1.1 Define which task operations may run, cancel, or supersede one another. Verify late completion after remove or reset and checkpoint or write failures with controlled ordering.
- [ ] 1.2 Tie pause, reset, and removal cleanup to the owned write drain. Verify that an old callback cannot recreate a task and removing a completed task preserves the file.

## 2. Publication and completion

- [ ] 2.1 Record and reconcile native publication by task UUID with verified destination evidence. Verify interruption before publication, lost helper reply after publication, and restart before browser metadata commit.
- [ ] 2.2 Acknowledge native publication after the browser task record commits and clean recovery records idempotently. Verify repeated finalization adopts a verified file once and leaves an unrelated naming collision intact.
- [ ] 2.3 Reconcile legacy Firefox export completion with current browser state after registering its waiter. Verify completion-before-listener, interruption, and repeated settlement with a controlled event fixture.
