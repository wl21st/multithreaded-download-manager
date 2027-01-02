import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
	DuplicateUrlGuard,
	HistoryRecordStatus,
	PersistentHistorySource,
	TransientTaskRecord,
	UrlAdmissionCandidate,
	UrlAdmissionDecision,
	UrlAdmissionOptions,
	AdmissionFacts,
	AdmissionPolicy,
	admissionOptionsFor,
} from '../../src/common/url-admission.js'
import type { DuplicateReason } from '../../src/common/task-data.js'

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
		async findBlockingMatches(urlKeys, lookupOpts) {
			historyLookups.push({
				keys: [...urlKeys],
				excludeHistoryId: lookupOpts?.excludeHistoryId,
				normalized: lookupOpts?.normalized,
			})
			if (options.throwOnHistory) throw options.throwOnHistory
			const statuses = new Set<HistoryRecordStatus>()
			const downloadedKeys = new Set<string>()
			for (const key of urlKeys) {
				for (const row of history.get(key) ?? []) {
					if (lookupOpts?.excludeHistoryId !== undefined && row.id === lookupOpts.excludeHistoryId) continue
					statuses.add(row.status)
					if (row.status === 'downloaded') downloadedKeys.add(key)
				}
			}
			return { statuses: [...statuses], downloadedKeys: [...downloadedKeys] }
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

describe('src/common/url-admission.ts (DuplicateUrlGuard standalone)', () => {
	it('lists every distinct matching transient task state', async () => {
		const url = 'https://example.com/progress.zip'
		const cases: { states: TransientTaskRecord['state'][]; expected: TransientTaskRecord['state'][] }[] = [
			{ states: ['queued'], expected: ['queued'] },
			{ states: ['downloading'], expected: ['downloading'] },
			{ states: ['saving'], expected: ['saving'] },
			{ states: ['paused'], expected: ['paused'] },
			{ states: ['queued', 'downloading'], expected: ['queued', 'downloading'] },
			{ states: ['saving', 'paused', 'queued', 'paused'], expected: ['queued', 'paused', 'saving'] },
		]
		for (const { states, expected } of cases) {
			const tasks: TransientTaskRecord[] = states.map((state, index) => ({ id: index + 1, url, state }))
			const { guard } = createInMemoryGuard({ tasks })
			const decision = await guard.checkCandidate({ url })
			assert.equal(decision.allowed, false)
			if (!decision.allowed) {
				assert.deepEqual(decision.reasons, expected.map(state => ({ kind: 'task', state })))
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
			if (!normal.allowed) assert.deepEqual(normal.reasons, [{ kind: 'task', state }])

			const overridden = await guard.checkCandidate({ url }, { ignoreHistory: true })
			assert.equal(overridden.allowed, false)
			if (!overridden.allowed) assert.deepEqual(overridden.reasons, [{ kind: 'task', state }])
			assert.equal(historyLookups.length, 2)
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
				assert.deepEqual(blocked.reasons, [{ kind: 'history', status }])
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
			| { outcome: 'duplicate'; reasons: DuplicateReason[] }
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
			onDuplicate: (_item, decision) => ({ outcome: 'duplicate', reasons: decision.reasons }),
			onError: (_item, error) => ({ outcome: 'failed', error: String(error) }),
		})

		await new Promise(r => setTimeout(r, 0))
		releaseFirst()
		const results = await batchPromise
		assert.deepEqual(results, [
			{ outcome: 'created', id: 1 },
			{ outcome: 'duplicate', reasons: [{ kind: 'in-flight' }] },
			{ outcome: 'duplicate', reasons: [{ kind: 'in-flight' }] },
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
		if (!blocked.allowed) assert.deepEqual(blocked.reasons, [{ kind: 'retained-completion' }])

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
		if (!fallbackBlocked.allowed) assert.deepEqual(fallbackBlocked.reasons, [{ kind: 'retained-completion' }])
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
		if (!collideHistory.allowed) assert.deepEqual(collideHistory.reasons, [{ kind: 'history', status: 'downloaded' }])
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
			if (!res.allowed) assert.deepEqual(res.reasons, [{ kind: 'task', state: 'queued' }])
		}

		// G2: stored active S, incoming T, ON -> blocks
		{
			const { guard } = createInMemoryGuard({
				tasks: [{ id: 1, url: S, state: 'downloading' }],
				normalizeRepeatedQuery: () => true,
			})
			const res = await guard.checkCandidate({ url: T })
			assert.equal(res.allowed, false)
			if (!res.allowed) assert.deepEqual(res.reasons, [{ kind: 'task', state: 'downloading' }])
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
			if (!res.allowed) assert.deepEqual(res.reasons, [{ kind: 'task', state: 'paused' }])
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
					onDuplicate: (_item, decision) => decision.reasons[0].kind,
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
			if (!res.allowed) assert.deepEqual(res.reasons, [{ kind: 'retained-completion' }])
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

	it('lists a live task together with every matching history status', async () => {
		const url = 'https://example.com/multi.zip'
		const { guard } = createInMemoryGuard({
			tasks: [{ id: 1, url, state: 'paused' }],
			history: new Map([[url, [{ id: 10, status: 'downloaded' }, { id: 11, status: 'queued' }]]]),
		})
		const decision = await guard.checkCandidate({ url })
		assert.equal(decision.allowed, false)
		if (!decision.allowed) {
			assert.deepEqual(decision.reasons, [
				{ kind: 'task', state: 'paused' },
				{ kind: 'history', status: 'downloaded' },
				{ kind: 'history', status: 'queued' },
			])
		}
	})

	it('still reports a retained task when history cannot be read, without claiming a history match', async () => {
		const url = 'https://example.com/unavailable.zip'
		const errors: unknown[] = []
		const { guard } = createInMemoryGuard({
			tasks: [{ id: 1, url, state: 'downloading' }],
			throwOnHistory: new Error('IDB down'),
			onHistoryError: error => errors.push(error),
		})
		const decision = await guard.checkCandidate({ url })
		assert.equal(decision.allowed, false)
		if (!decision.allowed) assert.deepEqual(decision.reasons, [{ kind: 'task', state: 'downloading' }])
		assert.equal(errors.length, 1)
	})

	it('omits history reasons for a history-only override while keeping live task blockers', async () => {
		const url = 'https://example.com/history-only.zip'
		const { guard } = createInMemoryGuard({
			tasks: [{ id: 1, url, state: 'queued' }],
			history: new Map([[url, [{ id: 10, status: 'paused' }]]]),
		})
		const decision = await guard.checkCandidate({ url }, { ignoreHistory: true })
		assert.equal(decision.allowed, false)
		if (!decision.allowed) assert.deepEqual(decision.reasons, [{ kind: 'task', state: 'queued' }])
	})

	it('admits an explicitly overridden entry past live tasks and history, and reports the bypass', async () => {
		const url = 'https://example.com/override.zip'
		const { guard, tasks } = createInMemoryGuard({
			tasks: [{ id: 1, url, state: 'paused' }],
			history: new Map([[url, [{ id: 10, status: 'downloaded' }]]]),
		})
		const decision = await guard.checkCandidate({ url }, { overrideDuplicates: true })
		assert.equal(decision.allowed, true)
		if (decision.allowed) assert.equal(decision.historyOverridden, false)
		assert.equal(tasks[0].state, 'paused')
	})

	it('rejects a multi-entry override before creating or reserving any entries', async () => {
		const { guard } = createInMemoryGuard()
		const items: UrlAdmissionCandidate[] = [
			{ url: 'https://cdn.example/claimed.bin' },
			{ url: 'https://cdn.example/other.bin' },
		]
		const results = await guard.admitBatch<UrlAdmissionCandidate, string>(items, {
			create: async () => assert.fail('A batch override must not create any entries'),
			onDuplicate: () => assert.fail('A batch override is an invalid request'),
			onError: (_item, error) => {
				assert.match(String(error), /exactly one entry/)
				return 'error'
			},
		}, { overrideDuplicates: true })
		assert.deepEqual(results, ['error', 'error'])
		for (const item of items) assert.equal(guard.hasTransientConflict(item), false)
	})

	it('does not use a downloaded record for one alias to confirm a different completion', async () => {
		const submittedUrl = 'https://origin.example/file.zip'
		const url = 'https://cdn.example/file.zip'
		const { guard, history } = createInMemoryGuard({
			tasks: [{ id: 1, url, state: 'completed', historyUnpersisted: true }],
			history: new Map([[submittedUrl, [{ id: 10, status: 'downloaded' }]]]),
		})
		const candidate = { url, submittedUrl }
		const unconfirmed = await guard.checkCandidate(candidate)
		assert.deepEqual(unconfirmed.allowed ? [] : unconfirmed.reasons, [
			{ kind: 'history', status: 'downloaded' }, { kind: 'retained-completion' },
		])

		history.set(url, [{ id: 20, status: 'downloaded' }])
		const confirmed = await guard.checkCandidate(candidate)
		assert.deepEqual(confirmed.allowed ? [] : confirmed.reasons, [{ kind: 'history', status: 'downloaded' }])
	})

	it('keeps an overriding entry reserved while it creates after the claim it collided with releases', async () => {
		const { guard } = createInMemoryGuard()
		const url = 'https://cdn.example/gap.bin'
		let failFirst!: () => void
		const firstGate = new Promise<void>(resolve => { failFirst = resolve })
		let releaseOverride!: () => void
		const overrideGate = new Promise<void>(resolve => { releaseOverride = resolve })
		const handlers = {
			onDuplicate: (_item: UrlAdmissionCandidate, decision: Extract<UrlAdmissionDecision, { allowed: false }>) =>
				decision.reasons.map(reason => reason.kind).join(','),
			onError: () => 'error',
		}

		const ordinary = guard.admitBatch<UrlAdmissionCandidate, string>([{ url }], {
			...handlers,
			create: async () => {
				await firstGate
				throw new Error('creation failed')
			},
		})
		await new Promise(r => setTimeout(r, 0))
		const override = guard.admitBatch<UrlAdmissionCandidate, string>([{ url }], {
			...handlers,
			create: async () => {
				await overrideGate
				return 'created'
			},
		}, { overrideDuplicates: true })
		await new Promise(r => setTimeout(r, 0))

		failFirst()
		assert.deepEqual(await ordinary, ['error'])
		await new Promise(r => setTimeout(r, 0))
		assert.equal(guard.hasTransientConflict({ url }), true)
		assert.deepEqual(await guard.admitBatch<UrlAdmissionCandidate, string>([{ url }], {
			...handlers,
			create: async () => 'created',
		}), ['in-flight'])

		releaseOverride()
		assert.deepEqual(await override, ['created'])
		assert.equal(guard.hasTransientConflict({ url }), false)
	})

	it('uses findBlockingMatchesBatch once per admitBatch, propagates excludeHistoryId, falls back when omitted, and degrades on error', async () => {
		const downloadedUrl = 'https://cdn.example/downloaded.bin'
		const pausedUrl = 'https://cdn.example/paused.bin'
		const liveUrl = 'https://cdn.example/live.bin'
		const completedUrl = 'https://cdn.example/completed.bin'
		const freshUrl = 'https://cdn.example/fresh.bin'

		const tasks: TransientTaskRecord[] = [
			{ id: 1, url: liveUrl, state: 'downloading' },
			{ id: 2, url: completedUrl, state: 'completed', historyUnpersisted: false },
		]
		const history = new Map<string, { id: number; status: HistoryRecordStatus }[]>([
			[downloadedUrl, [{ id: 10, status: 'downloaded' }]],
			[pausedUrl, [{ id: 20, status: 'paused' }]],
		])

		const singleCalls: (readonly string[])[] = []
		const batchCalls: { groups: readonly (readonly string[])[]; excludeHistoryId?: number; normalized?: boolean }[] = []
		const batchSource: PersistentHistorySource = {
			async findBlockingMatches(urlKeys) {
				singleCalls.push(urlKeys)
				return { statuses: [], downloadedKeys: [] }
			},
			async findBlockingMatchesBatch(keyGroups, lookupOpts) {
				batchCalls.push({
					groups: keyGroups.map(group => [...group]),
					excludeHistoryId: lookupOpts?.excludeHistoryId,
					normalized: lookupOpts?.normalized,
				})
				return keyGroups.map(group => {
					const statuses = new Set<HistoryRecordStatus>()
					const downloadedKeys = new Set<string>()
					for (const key of group) {
						for (const row of history.get(key) ?? []) {
							if (lookupOpts?.excludeHistoryId !== undefined && row.id === lookupOpts.excludeHistoryId) continue
							statuses.add(row.status)
							if (row.status === 'downloaded') downloadedKeys.add(key)
						}
					}
					return { statuses: [...statuses], downloadedKeys: [...downloadedKeys] }
				})
			},
		}

		const batchGuard = new DuplicateUrlGuard({ getTasks: () => tasks }, batchSource)
		const handlers = {
			create: async () => 'created',
			onDuplicate: (_item: UrlAdmissionCandidate, decision: Extract<UrlAdmissionDecision, { allowed: false }>) =>
				decision.reasons.map(r => r.kind === 'task' ? `task:${r.state}` : r.kind === 'history' ? `history:${r.status}` : r.kind).join(','),
			onError: () => 'error',
		}

		const outcomes = await batchGuard.admitBatch(
			[{ url: downloadedUrl }, { url: pausedUrl }, { url: liveUrl }, { url: freshUrl }],
			handlers,
			{ excludeHistoryId: 20 },
		)
		assert.deepEqual(outcomes, ['history:downloaded', 'created', 'task:downloading', 'created'])
		assert.equal(singleCalls.length, 0)
		assert.equal(batchCalls.length, 1)
		assert.equal(batchCalls[0].excludeHistoryId, 20)
		assert.equal(batchCalls[0].normalized, false)

		// Fallback when findBlockingMatchesBatch is omitted
		const fallbackLookups: number[] = []
		const fallbackGuard = new DuplicateUrlGuard(
			{ getTasks: () => tasks },
			{
				async findBlockingMatches(urlKeys) {
					fallbackLookups.push(urlKeys.length)
					const statuses: HistoryRecordStatus[] = urlKeys.includes(downloadedUrl) ? ['downloaded'] : []
					return { statuses, downloadedKeys: statuses.length ? [downloadedUrl] : [] }
				},
			},
		)
		const fallbackOutcomes = await fallbackGuard.admitBatch(
			[{ url: downloadedUrl }, { url: freshUrl }],
			handlers,
		)
		assert.deepEqual(fallbackOutcomes, ['history:downloaded', 'created'])
		assert.equal(fallbackLookups.length, 2)

		// Batch error reports once and falls back to live-task & completed-fallback checks per entry
		const errors: unknown[] = []
		const errorGuard = new DuplicateUrlGuard(
			{ getTasks: () => tasks },
			{
				async findBlockingMatches() {
					return assert.fail('should not call single lookup when batch lookup exists')
				},
				async findBlockingMatchesBatch() {
					throw new Error('batch IDB failure')
				},
			},
			err => errors.push(err),
		)
		const errorOutcomes = await errorGuard.admitBatch(
			[{ url: liveUrl }, { url: completedUrl }, { url: freshUrl }],
			handlers,
		)
		assert.deepEqual(errorOutcomes, ['task:downloading', 'retained-completion', 'created'])
		assert.equal(errors.length, 1)
	})

	it('releases earlier reservations when admitBatch throws during synchronous preparation', async () => {
		const { guard } = createInMemoryGuard()
		const firstUrl = 'https://example.com/first.bin'
		const failingCandidate: UrlAdmissionCandidate = {
			get url(): string {
				throw new Error('bad candidate url')
			},
		}

		await assert.rejects(
			() => guard.admitBatch(
				[{ url: firstUrl }, failingCandidate],
				{
					create: async () => 'created',
					onDuplicate: () => 'duplicate',
					onError: () => 'error',
				},
			),
			/bad candidate url/,
		)

		assert.equal(guard.hasTransientConflict({ url: firstUrl }), false)
		const decision = await guard.checkCandidate({ url: firstUrl })
		assert.equal(decision.allowed, true)
	})
})

describe('AdmissionPolicy (stateless, reused across decisions)', () => {
	const policy = new AdmissionPolicy()
	const facts = (f: Partial<AdmissionFacts> = {}): AdmissionFacts => ({
		states: [], inFlight: false, statuses: [], completionUnconfirmed: false, ...f,
	})
	const decide = (f: Partial<AdmissionFacts>, options?: UrlAdmissionOptions) =>
		policy.decide({ keys: ['k'], facts: facts(f), options })
	const paused: DuplicateReason = { kind: 'task', state: 'paused' }
	const inFlight: DuplicateReason = { kind: 'in-flight' }
	const downloaded: DuplicateReason = { kind: 'history', status: 'downloaded' }
	const retained: DuplicateReason = { kind: 'retained-completion' }

	it('allows a candidate with no matching facts and no override flag', () => {
		assert.deepEqual(decide({}), { allowed: true, keys: ['k'], historyOverridden: false })
	})

	const cases: Array<{
		name: string
		facts: Partial<AdmissionFacts>
		options?: UrlAdmissionOptions
		allowed: boolean
		blocking?: DuplicateReason[]
		historyOverridden?: boolean
	}> = [
		{ name: 'blocks a live task with no options', facts: { states: ['paused'] }, allowed: false, blocking: [paused] },
		{ name: 'blocks in-flight with no options', facts: { inFlight: true }, allowed: false, blocking: [inFlight] },
		{ name: 'blocks history with no options', facts: { statuses: ['downloaded'] }, allowed: false, blocking: [downloaded] },
		{
			name: 'ignoreHistory bypasses history and reports the override',
			facts: { statuses: ['downloaded'] }, options: { ignoreHistory: true }, allowed: true, historyOverridden: true,
		},
		{
			name: 'ignoreHistory bypasses retained completion and reports the override',
			facts: { completionUnconfirmed: true }, options: { ignoreHistory: true }, allowed: true, historyOverridden: true,
		},
		{
			name: 'ignoreHistory never bypasses a live task',
			facts: { states: ['paused'] }, options: { ignoreHistory: true }, allowed: false, blocking: [paused],
		},
		{
			name: 'ignoreHistory never bypasses in-flight',
			facts: { inFlight: true }, options: { ignoreHistory: true }, allowed: false, blocking: [inFlight],
		},
		{
			name: 'ignoreHistory keeps only the live task as a blocker in a mixed set',
			facts: { states: ['paused'], statuses: ['downloaded'], completionUnconfirmed: true },
			options: { ignoreHistory: true }, allowed: false, blocking: [paused],
		},
		{
			name: 'overrideDuplicates bypasses a live task without reporting a history override',
			facts: { states: ['paused'] }, options: { overrideDuplicates: true }, allowed: true, historyOverridden: false,
		},
		{
			name: 'overrideDuplicates bypasses in-flight',
			facts: { inFlight: true }, options: { overrideDuplicates: true }, allowed: true, historyOverridden: false,
		},
		{
			name: 'overrideDuplicates bypasses every fact at once',
			facts: { states: ['paused'], inFlight: true, statuses: ['downloaded'], completionUnconfirmed: true },
			options: { overrideDuplicates: true }, allowed: true, historyOverridden: false,
		},
		{
			name: 'overrideDuplicates wins over ignoreHistory and reports no history override',
			facts: { statuses: ['downloaded'] }, options: { ignoreHistory: true, overrideDuplicates: true },
			allowed: true, historyOverridden: false,
		},
		{
			name: 'false flags behave like no options',
			facts: { states: ['paused'] }, options: { ignoreHistory: false, overrideDuplicates: false },
			allowed: false, blocking: [paused],
		},
	]
	for (const c of cases) {
		it(c.name, () => {
			const decision = decide(c.facts, c.options)
			assert.equal(decision.allowed, c.allowed)
			assert.deepEqual(decision.keys, ['k'])
			if (decision.allowed) {
				assert.equal(decision.historyOverridden, c.historyOverridden ?? false)
			} else {
				assert.deepEqual(decision.reasons, c.blocking)
			}
		})
	}

	it('lists live task states in display order and appends in-flight last', () => {
		const decision = decide({ states: ['saving', 'paused', 'queued'], inFlight: true })
		assert.deepEqual(decision.allowed ? [] : decision.reasons, [
			{ kind: 'task', state: 'queued' },
			{ kind: 'task', state: 'paused' },
			{ kind: 'task', state: 'saving' },
			{ kind: 'in-flight' },
		])
	})

	it('lists history statuses in display order and ignores statuses outside the blocking set', () => {
		const decision = decide({ statuses: ['paused', 'downloaded', 'queued', 'failed'] })
		assert.deepEqual(decision.allowed ? [] : decision.reasons, [
			{ kind: 'history', status: 'downloaded' },
			{ kind: 'history', status: 'queued' },
			{ kind: 'history', status: 'paused' },
		])
		assert.equal(decide({ statuses: ['failed'] }).allowed, true)
	})

	it('reports an unconfirmed completion alongside a separate downloaded record', () => {
		const unconfirmed = decide({ completionUnconfirmed: true })
		assert.deepEqual(unconfirmed.allowed ? [] : unconfirmed.reasons, [retained])
		const mixed = decide({ statuses: ['downloaded'], completionUnconfirmed: true })
		assert.deepEqual(mixed.allowed ? [] : mixed.reasons, [downloaded, retained])
		assert.equal(decide({ completionUnconfirmed: false }).allowed, true)
	})

	it('gives the same answer for a candidate regardless of earlier decisions on the same instance', () => {
		const first = decide({ states: ['paused'] }, { ignoreHistory: true })
		decide({ inFlight: true })
		decide({ statuses: ['downloaded'] }, { overrideDuplicates: true })
		assert.deepEqual(decide({ states: ['paused'] }, { ignoreHistory: true }), first)
	})
})

describe('admission option helpers', () => {
	it('keeps admission options only when one of them changes admission', () => {
		assert.equal(admissionOptionsFor(undefined), undefined)
		assert.equal(admissionOptionsFor({}), undefined)
		assert.equal(admissionOptionsFor({ ignoreHistory: false, overrideDuplicates: false }), undefined)
		assert.deepEqual(admissionOptionsFor({ ignoreHistory: true }), { ignoreHistory: true })
		assert.deepEqual(admissionOptionsFor({ overrideDuplicates: true }), { overrideDuplicates: true })
	})
})
