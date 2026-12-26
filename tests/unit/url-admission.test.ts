import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
	DuplicateUrlGuard,
	HistoryRecordStatus,
	toSkipInfo,
	PersistentHistorySource,
	TransientTaskRecord,
	UrlAdmissionCandidate,
} from '../../src/common/url-admission.js'

function createInMemoryGuard(options: {
	tasks?: TransientTaskRecord[]
	history?: Map<string, { id: number; status: HistoryRecordStatus }[]>
	throwOnHistory?: Error
	onHistoryError?: (error: unknown) => void
	normalizeRepeatedQuery?: () => boolean
} = {}) {
	const tasks = options.tasks ?? []
	const history = options.history ?? new Map<string, { id: number; status: HistoryRecordStatus }[]>()
	const historyLookups: { keys: readonly string[]; excludeHistoryId?: number; normalized?: boolean }[] = []

	const historySource: PersistentHistorySource = {
		async findBlockingStatus(urlKeys, lookupOpts) {
			historyLookups.push({
				keys: [...urlKeys],
				excludeHistoryId: lookupOpts?.excludeHistoryId,
				normalized: lookupOpts?.normalized,
			})
			if (options.throwOnHistory) throw options.throwOnHistory
			const priority: HistoryRecordStatus[] = ['downloaded', 'queued', 'downloading', 'paused', 'failed']
			for (const status of priority) {
				for (const key of urlKeys) {
					const rows = history.get(key) ?? []
					const match = rows.find(row =>
						row.status === status &&
						(lookupOpts?.excludeHistoryId === undefined || row.id !== lookupOpts.excludeHistoryId),
					)
					if (match) return match.status
				}
			}
			return undefined
		},
	}

	const guard = new DuplicateUrlGuard(
		{ getTasks: () => tasks },
		historySource,
		options.onHistoryError,
		options.normalizeRepeatedQuery ? { normalizeRepeatedQuery: options.normalizeRepeatedQuery } : undefined,
	)

	return { guard, tasks, history, historyLookups }
}

describe('toSkipInfo', () => {
	it('maps each blocked guard decision to a skip reason and overridability', () => {
		assert.deepEqual(
			toSkipInfo({ allowed: false, reason: 'transient-active', keys: ['k'], taskState: 'paused' }),
			{ reason: 'task', taskState: 'paused', overridable: false },
		)
		assert.deepEqual(
			toSkipInfo({ allowed: false, reason: 'in-flight', keys: ['k'] }),
			{ reason: 'in-flight', overridable: false },
		)
		assert.deepEqual(
			toSkipInfo({ allowed: false, reason: 'history', keys: ['k'], historyStatus: 'downloaded' }),
			{ reason: 'history', historyStatus: 'downloaded', overridable: true },
		)
		assert.deepEqual(
			toSkipInfo({ allowed: false, reason: 'completed-unpersisted', keys: ['k'] }),
			{ reason: 'recent-completed', overridable: true },
		)
		assert.deepEqual(
			toSkipInfo({ allowed: false, reason: 'completed-fallback', keys: ['k'] }),
			{ reason: 'recent-completed', overridable: true },
		)
	})
})

describe('src/common/url-admission.ts (DuplicateUrlGuard standalone)', () => {
	it('reports the most progressed matching task state on transient-active', async () => {
		const url = 'https://example.com/progress.zip'
		const cases: { states: TransientTaskRecord['state'][]; expected: TransientTaskRecord['state'] }[] = [
			{ states: ['queued'], expected: 'queued' },
			{ states: ['downloading'], expected: 'downloading' },
			{ states: ['saving'], expected: 'saving' },
			{ states: ['paused'], expected: 'paused' },
			{ states: ['queued', 'downloading'], expected: 'downloading' },
			{ states: ['queued', 'paused', 'saving'], expected: 'saving' },
		]
		for (const { states, expected } of cases) {
			const tasks: TransientTaskRecord[] = states.map((state, index) => ({ id: index + 1, url, state }))
			const { guard } = createInMemoryGuard({ tasks })
			const decision = await guard.checkCandidate({ url })
			assert.equal(decision.allowed, false)
			if (!decision.allowed) {
				assert.equal(decision.reason, 'transient-active')
				assert.equal(decision.taskState, expected)
			}
		}
	})

	it('blocks queued, downloading, saving, and paused transient tasks even with ignoreHistory, but admits failed tasks', async () => {
		const blockingStates = ['queued', 'downloading', 'saving', 'paused'] as const
		for (const state of blockingStates) {
			const url = `https://example.com/${state}.zip`
			const { guard, historyLookups } = createInMemoryGuard({
				tasks: [{ id: 1, url, state }],
			})

			const normal = await guard.checkCandidate({ url })
			assert.equal(normal.allowed, false)
			if (!normal.allowed) assert.equal(normal.reason, 'transient-active')

			const overridden = await guard.checkCandidate({ url }, { ignoreHistory: true })
			assert.equal(overridden.allowed, false)
			if (!overridden.allowed) assert.equal(overridden.reason, 'transient-active')
			assert.equal(historyLookups.length, 0)
		}

		const { guard: failedGuard } = createInMemoryGuard({
			tasks: [{ id: 2, url: 'https://example.com/failed.zip', state: 'failed' }],
		})
		const allowed = await failedGuard.checkCandidate({ url: 'https://example.com/failed.zip' })
		assert.equal(allowed.allowed, true)
		if (allowed.allowed) assert.equal(allowed.historyOverridden, false)
	})

	it('blocks downloaded, queued, downloading, and paused persistent history statuses while allowing failed-only history', async () => {
		const blockingStatuses: HistoryRecordStatus[] = ['downloaded', 'queued', 'downloading', 'paused']
		for (const status of blockingStatuses) {
			const url = `https://cdn.example/${status}.tar.gz`
			const { guard } = createInMemoryGuard({
				history: new Map([[url, [{ id: 10, status }]]]),
			})

			const blocked = await guard.checkCandidate({ url })
			assert.equal(blocked.allowed, false)
			if (!blocked.allowed) {
				assert.equal(blocked.reason, 'history')
				assert.equal(blocked.historyStatus, status)
			}

			const overridden = await guard.checkCandidate({ url }, { ignoreHistory: true })
			assert.equal(overridden.allowed, true)
			if (overridden.allowed) assert.equal(overridden.historyOverridden, true)
		}

		// Failed-only history entry (even if adapter returns 'failed') is always admitted
		const { guard: failedGuard } = createInMemoryGuard({
			history: new Map([['https://cdn.example/fail.bin', [{ id: 11, status: 'failed' }]]]),
		})
		const admitted = await failedGuard.checkCandidate({ url: 'https://cdn.example/fail.bin' })
		assert.equal(admitted.allowed, true)
		if (admitted.allowed) assert.equal(admitted.historyOverridden, false)
	})

	it('detects redirect duplicates across both submittedUrl and effective final url in queue and history', async () => {
		const submitted = 'https://links.example/go?id=42'
		const finalUrl = 'https://cdn.example/releases/app.dmg'

		const { guard } = createInMemoryGuard({
			tasks: [{ id: 1, submittedUrl: submitted, url: finalUrl, state: 'downloading' }],
		})

		// Matching original submitted URL
		assert.equal((await guard.checkCandidate({ url: submitted })).allowed, false)
		// Matching redirected final URL directly
		assert.equal((await guard.checkCandidate({ url: finalUrl })).allowed, false)
		// Different entry redirecting to the same final URL
		assert.equal((await guard.checkCandidate({
			submittedUrl: 'https://mirror.example/dl',
			url: finalUrl,
		})).allowed, false)

		// Direct task in queue matched when incoming redirect lands on it
		const { guard: reverseGuard } = createInMemoryGuard({
			tasks: [{ id: 2, url: finalUrl, state: 'queued' }],
		})
		assert.equal((await reverseGuard.checkCandidate({
			submittedUrl: submitted,
			url: finalUrl,
		})).allowed, false)

		// History lookup receives both normalized keys
		const { guard: histGuard, historyLookups } = createInMemoryGuard({
			history: new Map([[finalUrl, [{ id: 5, status: 'downloaded' }]]]),
		})
		const histDecision = await histGuard.checkCandidate({ submittedUrl: submitted, url: finalUrl })
		assert.equal(histDecision.allowed, false)
		assert.deepEqual(historyLookups[0].keys, [submitted, finalUrl])
	})

	it('normalizes URL parts per spec during comparison and preserves query parameter order and scheme', async () => {
		const { guard } = createInMemoryGuard({
			tasks: [{
				id: 1,
				url: 'https://example.com/files/~user/doc%3A1.zip?a=1&b=2',
				state: 'queued',
			}],
		})

		const equivalent = [
			'HTTPS://EXAMPLE.COM:443/dir/../files/%7euser/doc%3a1.zip?a=1&b=2#section',
			'  https://example.com/files/%7Euser/doc%3A1.zip?a=%31&b=%32  ',
		]
		for (const candidate of equivalent) {
			const res = await guard.checkCandidate({ url: candidate })
			assert.equal(res.allowed, false, `expected ${candidate} to be detected as duplicate`)
		}

		// Reordered query parameters and different scheme remain distinct per spec
		assert.equal((await guard.checkCandidate({
			url: 'https://example.com/files/~user/doc%3A1.zip?b=2&a=1',
		})).allowed, true)
		assert.equal((await guard.checkCandidate({
			url: 'http://example.com/files/~user/doc%3A1.zip?a=1&b=2',
		})).allowed, true)
	})

	it('reserves both submittedUrl and url synchronously across concurrent admitBatch submissions', async () => {
		const { guard, tasks } = createInMemoryGuard()
		let releaseFirst!: () => void
		const firstGate = new Promise<void>(resolve => { releaseFirst = resolve })

		const items: UrlAdmissionCandidate[] = [
			{ submittedUrl: 'https://origin.example/r1', url: 'https://cdn.example/shared.bin' },
			{ url: 'https://cdn.example/shared.bin' },
			{ url: 'https://origin.example/r1#frag' },
			{ url: 'https://cdn.example/unique.bin' },
		]

		let createdCount = 0
		type BatchOutcome =
			| { outcome: 'created'; id: number }
			| { outcome: 'duplicate'; reason: string }
			| { outcome: 'failed'; error: string }
		const batchPromise = guard.admitBatch<UrlAdmissionCandidate, BatchOutcome>(items, {
			create: async (item) => {
				const id = ++createdCount
				if (id === 1) {
					// While item 1 is still in-flight, synchronous conflict check sees both keys
					assert.equal(guard.hasTransientConflict({ url: 'https://cdn.example/shared.bin' }), true)
					assert.equal(guard.hasTransientConflict({ url: 'https://origin.example/r1' }), true)
					await firstGate
				}
				tasks.push({ id, ...item, state: 'queued' })
				return { outcome: 'created', id }
			},
			onDuplicate: (_item, decision) => ({ outcome: 'duplicate', reason: decision.reason }),
			onError: (_item, error) => ({ outcome: 'failed', error: String(error) }),
		})

		await new Promise(r => setTimeout(r, 0))
		releaseFirst()
		const results = await batchPromise
		assert.deepEqual(results, [
			{ outcome: 'created', id: 1 },
			{ outcome: 'duplicate', reason: 'in-flight' },
			{ outcome: 'duplicate', reason: 'in-flight' },
			{ outcome: 'created', id: 2 },
		])
		// Reservations are released after completion
		assert.equal(guard.hasTransientConflict({ url: 'https://cdn.example/other.bin' }), false)
	})

	it('protects unpersisted completed tasks and falls back to completed tasks when history throws', async () => {
		// Unpersisted completed task still blocks even if history lookup returns undefined
		const { guard: unpersistedGuard } = createInMemoryGuard({
			tasks: [{
				id: 1,
				submittedUrl: 'https://example.com/start',
				url: 'https://cdn.example/done.bin',
				state: 'completed',
				historyUnpersisted: true,
			}],
		})
		const blocked = await unpersistedGuard.checkCandidate({ url: 'https://cdn.example/done.bin' })
		assert.equal(blocked.allowed, false)
		if (!blocked.allowed) assert.equal(blocked.reason, 'completed-unpersisted')

		// Persisted completed task whose history row was deleted is eligible again
		const { guard: deletedHistoryGuard } = createInMemoryGuard({
			tasks: [{
				id: 1,
				url: 'https://cdn.example/deleted-from-history.bin',
				state: 'completed',
				historyUnpersisted: false,
			}],
		})
		assert.equal((await deletedHistoryGuard.checkCandidate({
			url: 'https://cdn.example/deleted-from-history.bin',
		})).allowed, true)

		// History error triggers fallback to completed tasks
		const errors: unknown[] = []
		const { guard: errorGuard } = createInMemoryGuard({
			tasks: [{
				id: 1,
				url: 'https://cdn.example/fallback.bin',
				state: 'completed',
				historyUnpersisted: false,
			}],
			throwOnHistory: new Error('IDB unavailable'),
			onHistoryError: err => errors.push(err),
		})
		const fallbackBlocked = await errorGuard.checkCandidate({ url: 'https://cdn.example/fallback.bin' })
		assert.equal(fallbackBlocked.allowed, false)
		if (!fallbackBlocked.allowed) assert.equal(fallbackBlocked.reason, 'completed-fallback')
		assert.equal(errors.length, 1)

		// Non-matching URL is still admitted when history throws
		assert.equal((await errorGuard.checkCandidate({
			url: 'https://cdn.example/brand-new.bin',
		})).allowed, true)
	})

	it('respects excludeTaskId and excludeHistoryId for task URL editing checks', async () => {
		const { guard, historyLookups } = createInMemoryGuard({
			tasks: [
				{ id: 1, url: 'https://example.com/self.zip', state: 'paused' },
				{ id: 2, url: 'https://example.com/other.zip', state: 'queued' },
			],
			history: new Map([
				['https://example.com/self.zip', [{ id: 101, status: 'paused' }]],
				['https://example.com/hist-done.zip', [{ id: 102, status: 'downloaded' }]],
			]),
		})

		assert.equal(guard.hasTransientConflict(
			{ url: 'https://example.com/self.zip' },
			{ excludeTaskId: 1 },
		), false)
		assert.equal(guard.hasTransientConflict(
			{ url: 'https://example.com/other.zip' },
			{ excludeTaskId: 1 },
		), true)

		const selfEdit = await guard.checkCandidate(
			{ url: 'https://example.com/self.zip' },
			{ excludeTaskId: 1, excludeHistoryId: 101 },
		)
		assert.equal(selfEdit.allowed, true)
		assert.equal(historyLookups[0].excludeHistoryId, 101)

		const collideHistory = await guard.checkCandidate(
			{ url: 'https://example.com/hist-done.zip' },
			{ excludeTaskId: 1, excludeHistoryId: 101 },
		)
		assert.equal(collideHistory.allowed, false)
		if (!collideHistory.allowed) assert.equal(collideHistory.reason, 'history')
	})

	it('normalizes repeated-query keys symmetrically when enabled and keeps raw keys when disabled (G1–G9)', async () => {
		const S = 'https://a.com/dl?click=1'
		const D = `${S}?click=1`
		const T = `${S}?click=1?click=1`

		// G1: stored active D, incoming S, ON -> blocks (transient-active)
		{
			const { guard } = createInMemoryGuard({
				tasks: [{ id: 1, url: D, state: 'queued' }],
				normalizeRepeatedQuery: () => true,
			})
			const res = await guard.checkCandidate({ url: S })
			assert.equal(res.allowed, false)
			if (!res.allowed) assert.equal(res.reason, 'transient-active')
		}

		// G2: stored active S, incoming T, ON -> blocks
		{
			const { guard } = createInMemoryGuard({
				tasks: [{ id: 1, url: S, state: 'downloading' }],
				normalizeRepeatedQuery: () => true,
			})
			const res = await guard.checkCandidate({ url: T })
			assert.equal(res.allowed, false)
			if (!res.allowed) assert.equal(res.reason, 'transient-active')
		}

		// G3 & G4: stored active D, OFF -> S admitted, D blocked
		{
			const { guard } = createInMemoryGuard({
				tasks: [{ id: 1, url: D, state: 'paused' }],
				normalizeRepeatedQuery: () => false,
			})
			assert.equal((await guard.checkCandidate({ url: S })).allowed, true)
			const res = await guard.checkCandidate({ url: D })
			assert.equal(res.allowed, false)
			if (!res.allowed) assert.equal(res.reason, 'transient-active')
		}

		// G5: in-flight D vs concurrent S, ON -> second is in-flight duplicate
		{
			const { guard } = createInMemoryGuard({ normalizeRepeatedQuery: () => true })
			let releaseFirst!: () => void
			const gate = new Promise<void>(resolve => { releaseFirst = resolve })
			const batch = guard.admitBatch(
				[{ url: D }, { url: S }],
				{
					create: async () => {
						await gate
						return 'created' as const
					},
					onDuplicate: (_item, decision) => decision.reason,
					onError: () => 'error' as const,
				},
			)
			await new Promise(r => setTimeout(r, 0))
			releaseFirst()
			assert.deepEqual(await batch, ['created', 'in-flight'])
		}

		// G6: completed task D, history throws, incoming S, ON -> blocks (completed-fallback)
		{
			const { guard } = createInMemoryGuard({
				tasks: [{ id: 1, url: D, state: 'completed' }],
				throwOnHistory: new Error('IDB down'),
				normalizeRepeatedQuery: () => true,
			})
			const res = await guard.checkCandidate({ url: S })
			assert.equal(res.allowed, false)
			if (!res.allowed) assert.equal(res.reason, 'completed-fallback')
		}

		// G7 & G8: findBlockingStatus receives { normalized: true/false } and toggling takes effect immediately
		{
			let mode = false
			const { guard, historyLookups } = createInMemoryGuard({
				tasks: [{ id: 1, url: D, state: 'queued' }],
				normalizeRepeatedQuery: () => mode,
			})
			const offCheck = await guard.checkCandidate({ url: D.replace('click=1', 'other=2') })
			assert.equal(offCheck.allowed, true)
			assert.equal(historyLookups[0].normalized, false)
			assert.deepEqual(historyLookups[0].keys, ['https://a.com/dl?other=2?click=1'])

			// G8: toggle OFF -> ON
			assert.equal((await guard.checkCandidate({ url: S })).allowed, true)
			mode = true
			assert.equal((await guard.checkCandidate({ url: S })).allowed, false)

			const onCheck = await guard.checkCandidate({ url: 'https://a.com/dl?other=2?other=2' })
			assert.equal(onCheck.allowed, true)
			const lastLookup = historyLookups[historyLookups.length - 1]
			assert.equal(lastLookup.normalized, true)
			assert.deepEqual(lastLookup.keys, ['https://a.com/dl?other=2'])
		}

		// G9: excludeTaskId of task D admits S (edit of self)
		{
			const { guard } = createInMemoryGuard({
				tasks: [{ id: 42, url: D, state: 'paused' }],
				normalizeRepeatedQuery: () => true,
			})
			assert.equal((await guard.checkCandidate({ url: S }, { excludeTaskId: 42 })).allowed, true)
		}
	})
})
