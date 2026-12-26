# Proposal

## Why

When a task is removed while incomplete, `Task.remove()` queues `markIncompleteRemovedAsFailed` on the task's history chain. Later updates from the same task are queued after it. The reproduction found one such late update: a removal that lands during a direct-storage task's final commit. `MultithreadedTask` publishes the file (`finalizeDirectFile`) and then calls `commitUpdate({ state: 'completed' })`. A removal during that commit's storage write leaves the history row at `downloaded`.

That outcome is correct. The file was published before the commit, and `DirectFileChunkStorage.delete()` keeps a finalized file (it only acknowledges publication). So the history row reflects a file that exists on disk. The guard this change first proposed would have recorded `failed` for that file, which is wrong. The existing scenario in `download-history` ("removed before completing becomes `failed`") does not say what happens when the file is published after removal, so the spec is ambiguous here.

## What Changes

- No code change is proposed.
- The change records the finding and asks for a decision: should a removed task whose file was published keep `downloaded`? The recommended answer is yes, and the spec delta states it.
- The spec delta documents this case so the ambiguous scenario has a clear rule.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `download-history`: adds a requirement that a removed task whose file was published before removal keeps its `downloaded` status.

## Impact

- No source change in this change.
- No test change in this change. A faithful reproduction needs a real direct-storage run through `finalizeDirectFile`, which the earlier stub-only attempt did not do.
- If the decision is the opposite (the file should not count), the fix belongs in the completion path, not in a history guard.
