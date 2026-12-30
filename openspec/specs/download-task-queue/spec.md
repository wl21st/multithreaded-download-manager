# download-task-queue Specification

## Purpose

Control how many downloads the manager runs globally and per hostname, and start waiting downloads as capacity becomes available.

## Requirements

### Requirement: Configure global and per-host task limits

The manager SHALL provide a global maximum for active tasks, defaulting to 10, and optional overrides for exact hostnames. Limits SHALL be positive integers. A host without an override SHALL inherit the current global value. All active tasks SHALL count toward the single global maximum. A missing or previously blank global setting SHALL resolve to 10.

#### Scenario: Unconfigured hosts share the default total

- **WHEN** the global limit and host overrides are unset and eleven downloads from several hosts are submitted
- **THEN** at most ten are active and the remaining download waits in the queue

#### Scenario: An explicit maximum is preserved after upgrade

- **WHEN** an existing installation has a valid saved simultaneous-download limit of 4
- **THEN** the global maximum and the default for hosts without an override are both 4

#### Scenario: A host override exceeds the global maximum

- **WHEN** a host override is 12 and the global maximum is 10
- **THEN** tasks for that host still obey the global maximum of 10 together with tasks from other hosts

#### Scenario: A settings edit is invalid

- **WHEN** the user enters a nonpositive or noninteger limit, an invalid hostname, or duplicate rules for the same normalized hostname
- **THEN** the manager reports the invalid setting and keeps the last valid configuration in effect

### Requirement: Use the submitted URL hostname for queue assignment

The manager SHALL group tasks by the normalized hostname of the submitted download URL. It SHALL use exact hostname matching across URL schemes, ports, and paths, and SHALL keep the assignment through redirects and restart. Hostname grouping SHALL NOT rewrite the submitted or effective transfer URL. Repeated-query normalization remains a duplicate-admission concern separate from queue assignment. For older tasks with only a stored transfer URL, it SHALL derive the hostname from that URL. An explicit URL edit SHALL determine the hostname for future admission.

#### Scenario: Related hostname variants

- **WHEN** downloads use `https://FILES.example.com:8443/a`, `http://files.example.com/b`, and `https://cdn.files.example.com/c`
- **THEN** the first two share the `files.example.com` limit and the third uses the limit for `cdn.files.example.com`

#### Scenario: A transfer is redirected and restored

- **WHEN** a task submitted for `files.example.com` transfers from `cdn.example.net` after a redirect and is later restored
- **THEN** the task continues to use the limit for `files.example.com`

#### Scenario: The user edits a queued task URL

- **WHEN** the user changes the queued task's URL to a different hostname
- **THEN** the manager evaluates its new hostname and starts it if it is the oldest eligible task and both limits allow it

### Requirement: Start the oldest eligible task

The manager SHALL route start and resume requests through one queue in enqueue order. It SHALL start an eligible task only when both limits have capacity, skip tasks blocked by a full host, and start each task at most once per admission. A waiting task SHALL appear as `Queued` and SHALL issue no task-owned network requests or start destination preparation while waiting.

#### Scenario: Another host has capacity

- **WHEN** host A is full, the oldest waiting task belongs to A, and a later task belongs to B with both host and global capacity available
- **THEN** the later task can start while the task for A stays queued

#### Scenario: Start requests race for the last slot

- **WHEN** starts are requested concurrently and only one applicable slot remains
- **THEN** only the oldest eligible task begins startup and the other eligible tasks stay queued until there is capacity

#### Scenario: A queued task is paused, reset, or removed

- **WHEN** the user pauses, resets, or removes a queued task
- **THEN** the manager removes its start request and a later release of capacity does not start it

### Requirement: Hold capacity through saving

The manager SHALL count one global and one host slot per admitted task from before startup until completion or until work has stopped after pause, reset, cancellation, or terminal failure. Saving SHALL continue to occupy both slots. The manager SHALL release each task's slots once and automatically reconsider waiting tasks when capacity is released.

#### Scenario: Saving keeps the host occupied until completion

- **WHEN** two tasks for a host limited to two are active and one or both enter `Saving` while a third task for the host is queued
- **THEN** the third task remains queued while both slots are occupied
- **AND** once one task reaches `Completed`, the third starts automatically if the global limit also allows it

#### Scenario: Saving also occupies the global pool

- **WHEN** every global slot is in use, including one task in `Saving`, and a task for a different host is queued
- **THEN** the queued task waits until a global slot is released

#### Scenario: An attempt stops before completion

- **WHEN** an admitted task pauses, is reset or canceled, or fails during startup, transfer, or saving where the action is supported
- **THEN** its slots become available once its work has stopped and the next eligible task is reconsidered
- **AND** a delayed callback cannot release slots belonging to a later attempt

### Requirement: Apply limit changes to waiting tasks

The manager SHALL recheck the queue using the current global and host limits after a valid settings update. Lowering a limit below current usage SHALL allow active tasks to finish and SHALL block further starts against that limit until usage falls below it.

#### Scenario: A full host gains capacity

- **WHEN** removing or raising a host override leaves both limits with capacity
- **THEN** the manager starts eligible tasks up to the new capacity without waiting for a completion event

#### Scenario: A lower limit drains existing work

- **WHEN** the user lowers a limit to two while three tasks occupy it
- **THEN** existing tasks continue and queued tasks can start against that limit only once its active count falls below two

### Requirement: Restore the queue under current limits

On startup the manager SHALL restore waiting tasks in their saved queue order and apply the same limits to tasks eligible for automatic download or save recovery. Tasks deliberately paused by the user SHALL remain paused. Older queued records without saved queue order SHALL be restored in stable task ID order.

#### Scenario: Restart restores a mix of tasks

- **WHEN** Firefox restarts with queued tasks, a deliberately paused task, and interrupted work eligible for automatic recovery
- **THEN** restored work follows the global and host limits, queued tasks keep their relative order, and the deliberately paused task remains paused

### Requirement: Keep the saved limits when a limit save fails
A limit edit MUST take effect only after it is saved. If saving a global limit or a host rule fails, the manager MUST keep the previously saved limits in effect, MUST NOT retain the failed edit for later saves, and MUST show the failure next to the field the user changed.

#### Scenario: Global limit save fails
- **WHEN** the user changes the global limit and the save fails
- **THEN** the previously saved global limit remains in effect
- **AND** the limit field shows the failure and the previously saved value

#### Scenario: Host rule save fails and a later edit succeeds
- **WHEN** the user adds a host rule and the save fails, and the user then adds a different host rule that saves successfully
- **THEN** the stored rules contain only the successfully saved rule
- **AND** the failed rule is not shown as saved

#### Scenario: Host rule edit or removal fails
- **WHEN** a host rule edit or removal fails to save
- **THEN** the rule list shows the rules as last saved
- **AND** the failure is shown next to the affected row
