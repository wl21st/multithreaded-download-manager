import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { DownloadQueueScheduler, QueuedTaskEntry, QueueReservation } from '../../src/background/queue-scheduler.js'

describe('src/background/queue-scheduler.ts', () => {
	it('defaults to global limit 10 across hosts and queues the 11th task', () => {
		const dispatched: QueuedTaskEntry[] = []
		const scheduler = new DownloadQueueScheduler({
			onDispatch(entry) {
				dispatched.push(entry)
			},
		})

		for (let i = 1; i <= 11; i++) {
			scheduler.enqueue({
				taskId: i,
				host: `host-${i}.example.com`,
				intent: 'download',
				queueOrder: i,
			})
		}

		assert.equal(dispatched.length, 10)
		assert.equal(scheduler.getActiveGlobalCount(), 10)
		assert.deepEqual(scheduler.getQueuedEntries().map(e => e.taskId), [11])
	})

	it('enforces configured and inherited host limits and keeps host overrides bounded by global cap', () => {
		const dispatched: number[] = []
		const scheduler = new DownloadQueueScheduler({
			limits: {
				globalLimit: 4,
				hostLimits: new Map([
					['alpha.example', 2],
					['gamma.example', 12], // override above global limit of 4
				]),
			},
			onDispatch(entry) {
				dispatched.push(entry.taskId)
			},
		})

		// Host alpha has explicit override 2: 3rd alpha task waits, while beta (inherited 4) can start.
		scheduler.enqueue({ taskId: 1, host: 'alpha.example', intent: 'download', queueOrder: 1 })
		scheduler.enqueue({ taskId: 2, host: 'alpha.example', intent: 'download', queueOrder: 2 })
		scheduler.enqueue({ taskId: 3, host: 'alpha.example', intent: 'download', queueOrder: 3 })
		scheduler.enqueue({ taskId: 4, host: 'beta.example', intent: 'download', queueOrder: 4 })

		assert.deepEqual(dispatched, [1, 2, 4])
		assert.equal(scheduler.getActiveHostCount('alpha.example'), 2)
		assert.equal(scheduler.getActiveHostCount('beta.example'), 1)
		assert.deepEqual(scheduler.getQueuedEntries().map(e => e.taskId), [3])

		// Remaining 1 global slot goes to gamma (override 12 still obeys global cap 4).
		scheduler.enqueue({ taskId: 5, host: 'gamma.example', intent: 'download', queueOrder: 5 })
		scheduler.enqueue({ taskId: 6, host: 'gamma.example', intent: 'download', queueOrder: 6 })
		assert.deepEqual(dispatched, [1, 2, 4, 5])
		assert.equal(scheduler.getActiveGlobalCount(), 4)
		assert.deepEqual(scheduler.getQueuedEntries().map(e => e.taskId), [3, 6])
	})

	it('selects FIFO across eligible hosts while skipping saturated hosts, and reserves synchronously before dispatch', () => {
		const dispatched: number[] = []
		let observedActiveDuringDispatch = 0
		let observedQueuedDuringDispatch = true

		const scheduler = new DownloadQueueScheduler({
			limits: {
				globalLimit: 3,
				hostLimits: new Map([['full.example', 1]]),
			},
			onDispatch(entry) {
				dispatched.push(entry.taskId)
				// Reservation must already be recorded before dispatch callback runs.
				observedActiveDuringDispatch = scheduler.getActiveGlobalCount()
				observedQueuedDuringDispatch = scheduler.isQueued(entry.taskId)
			},
		})

		scheduler.enqueue({ taskId: 10, host: 'full.example', intent: 'download', queueOrder: 1 })
		assert.equal(observedActiveDuringDispatch, 1)
		assert.equal(observedQueuedDuringDispatch, false)

		// Enqueue 2nd full.example (blocked), then 2 tasks for free.example; FIFO admits oldest free.example.
		scheduler.enqueue({ taskId: 11, host: 'full.example', intent: 'download', queueOrder: 2 })
		scheduler.enqueue({ taskId: 12, host: 'free.example', intent: 'download', queueOrder: 3 })
		scheduler.enqueue({ taskId: 13, host: 'free.example', intent: 'download', queueOrder: 4 })

		assert.deepEqual(dispatched, [10, 12, 13])
		assert.deepEqual(scheduler.getQueuedEntries().map(e => e.taskId), [11])
	})

	it('resolves competing starts for the final slot and handles duplicate or stale attempt releases safely', () => {
		const reservations = new Map<number, QueueReservation>()
		const dispatched: number[] = []
		const scheduler = new DownloadQueueScheduler({
			limits: { globalLimit: 1, hostLimits: new Map() },
			onDispatch(entry, reservation) {
				dispatched.push(entry.taskId)
				reservations.set(entry.taskId, reservation)
			},
		})

		// Competing starts: only oldest eligible (1) acquires the single slot; duplicate enqueue of 1 is ignored.
		assert.equal(scheduler.enqueue({ taskId: 1, host: 'a.example', intent: 'download', queueOrder: 1 }), true)
		assert.equal(scheduler.enqueue({ taskId: 1, host: 'a.example', intent: 'download', queueOrder: 2 }), false)
		assert.equal(scheduler.enqueue({ taskId: 2, host: 'b.example', intent: 'download', queueOrder: 3 }), true)
		assert.equal(scheduler.enqueue({ taskId: 3, host: 'c.example', intent: 'download', queueOrder: 4 }), true)
		assert.deepEqual(dispatched, [1])

		const firstLease = reservations.get(1)!
		// Release attempt 1 -> admits task 2.
		assert.equal(scheduler.release(1, firstLease.token), true)
		assert.deepEqual(dispatched, [1, 2])

		// Duplicate release with firstLease is a no-op and does not release task 2's slot or admit task 3.
		assert.equal(scheduler.release(1, firstLease.token), false)
		assert.deepEqual(dispatched, [1, 2])
		assert.equal(scheduler.getActiveGlobalCount(), 1)

		// Task 1 starts a second attempt while task 2 finishes -> stale firstLease cannot release attempt 2.
		const secondLease = reservations.get(2)!
		assert.equal(scheduler.release(2, secondLease.token), true)
		assert.deepEqual(dispatched, [1, 2, 3])
		const thirdLease = reservations.get(3)!
		scheduler.release(3, thirdLease.token)

		assert.equal(scheduler.enqueue({ taskId: 1, host: 'a.example', intent: 'download', queueOrder: 5 }), true)
		const attempt2Lease = reservations.get(1)!
		assert.notEqual(attempt2Lease.token, firstLease.token)

		// Stale token from attempt 1 must be ignored.
		assert.equal(scheduler.release(1, firstLease.token), false)
		assert.equal(scheduler.isActive(1), true)
		assert.equal(scheduler.getActiveHostCount('a.example'), 1)

		// Owning token releases attempt 2 cleanly.
		assert.equal(scheduler.release(1, attempt2Lease.token), true)
		assert.equal(scheduler.isActive(1), false)
		assert.equal(scheduler.getActiveGlobalCount(), 0)
	})

	it('cancels queued intents and applies atomic settings updates (raising, removing, and lowering below usage)', () => {
		const reservations = new Map<number, QueueReservation>()
		const dispatched: number[] = []
		const scheduler = new DownloadQueueScheduler({
			limits: {
				globalLimit: 3,
				hostLimits: new Map([['a.example', 1]]),
			},
			onDispatch(entry, reservation) {
				dispatched.push(entry.taskId)
				reservations.set(entry.taskId, reservation)
			},
		})

		scheduler.enqueue({ taskId: 1, host: 'a.example', intent: 'download', queueOrder: 1 })
		scheduler.enqueue({ taskId: 2, host: 'a.example', intent: 'download', queueOrder: 2 })
		scheduler.enqueue({ taskId: 3, host: 'a.example', intent: 'download', queueOrder: 3 })
		scheduler.enqueue({ taskId: 4, host: 'a.example', intent: 'download', queueOrder: 4 })
		assert.deepEqual(dispatched, [1])

		// Remove queued intent 2 -> later capacity release skips 2 and starts 3.
		assert.equal(scheduler.cancelQueued(2), true)
		assert.equal(scheduler.cancelQueued(999), false)

		// Raise a.example limit to 2 -> immediately admits 3.
		scheduler.updateLimits({
			globalLimit: 3,
			hostLimits: new Map([['a.example', 2]]),
		})
		assert.deepEqual(dispatched, [1, 3])

		// Remove a.example override (inherits global 3) -> immediately admits 4 (now 3 active on a.example).
		scheduler.updateLimits({
			globalLimit: 3,
			hostLimits: new Map(),
		})
		assert.deepEqual(dispatched, [1, 3, 4])
		assert.equal(scheduler.getActiveHostCount('a.example'), 3)

		// Lower host limit to 2 while 3 are active -> existing 3 finish, and a 4th queued task waits until usage < 2.
		scheduler.updateLimits({
			globalLimit: 5,
			hostLimits: new Map([['a.example', 2]]),
		})
		scheduler.enqueue({ taskId: 5, host: 'a.example', intent: 'download', queueOrder: 5 })
		assert.equal(scheduler.getActiveHostCount('a.example'), 3)
		assert.deepEqual(dispatched, [1, 3, 4])

		// Releasing 1 drops active count from 3 to 2 (still >= 2), so task 5 still waits.
		scheduler.release(1, reservations.get(1)!.token)
		assert.equal(scheduler.getActiveHostCount('a.example'), 2)
		assert.deepEqual(dispatched, [1, 3, 4])

		// Releasing 3 drops active count from 2 to 1 (< 2), so task 5 starts.
		scheduler.release(3, reservations.get(3)!.token)
		assert.deepEqual(dispatched, [1, 3, 4, 5])
	})

	it('allows immediate re-enqueue while a stopping attempt is cleaning up and starts it only after release', () => {
		const dispatched: symbol[] = []
		const scheduler = new DownloadQueueScheduler({
			limits: { globalLimit: 1, hostLimits: new Map() },
			onDispatch(_entry, reservation) {
				dispatched.push(reservation.token)
			},
		})

		scheduler.enqueue({ taskId: 1, host: 'a.example', intent: 'download', queueOrder: 1 })
		assert.equal(dispatched.length, 1)
		const lease1 = dispatched[0]

		// Task 1 stops (async cleanup pending): markStopping keeps slot occupied until release.
		assert.equal(scheduler.markStopping(1, lease1), true)
		assert.equal(scheduler.getActiveGlobalCount(), 1)

		// Immediate restart of task 1 is queued rather than dropped, and does not dispatch yet.
		assert.equal(scheduler.enqueue({ taskId: 1, host: 'a.example', intent: 'download', queueOrder: 2 }), true)
		assert.equal(dispatched.length, 1)
		assert.equal(scheduler.isQueued(1), true)

		// Once cleanup finishes and releases lease1, attempt 2 dispatches immediately.
		assert.equal(scheduler.release(1, lease1), true)
		assert.equal(dispatched.length, 2)
		assert.equal(scheduler.isQueued(1), false)
		assert.equal(scheduler.isActive(1), true)
	})
})
