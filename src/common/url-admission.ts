import { getTaskURLMatchingKeys } from './common.js'
import { BLOCKING_HISTORY_STATUSES } from './download-history.js'
import type { BlockingHistoryMatches, DownloadHistoryStatus } from './download-history.js'
import type { DuplicateReason, TaskAdmissionOptions } from './task-data.js'

export type TransientTaskState =
	| 'downloading'
	| 'saving'
	| 'queued'
	| 'paused'
	| 'completed'
	| 'failed'

export type HistoryRecordStatus = DownloadHistoryStatus

export interface UrlAdmissionCandidate {
	url?: string
	submittedUrl?: string
}

export interface TransientTaskRecord extends UrlAdmissionCandidate {
	id?: number
	state: TransientTaskState
	/** True when a completed task has not been confirmed persisted to persistent history. */
	historyUnpersisted?: boolean
}

export interface TransientTaskSource {
	getTasks(): Iterable<Readonly<TransientTaskRecord>>
}

export interface HistoryLookupOptions {
	excludeHistoryId?: number
	normalized?: boolean
}

export interface DuplicateUrlGuardOptions {
	normalizeRepeatedQuery?: () => boolean
}

export interface PersistentHistorySource {
	findBlockingMatches(
		urlKeys: readonly string[],
		options?: HistoryLookupOptions,
	): Promise<BlockingHistoryMatches>
	findBlockingMatchesBatch?(
		keyGroups: readonly (readonly string[])[],
		options?: HistoryLookupOptions,
	): Promise<BlockingHistoryMatches[]>
}

export interface UrlAdmissionOptions {
	ignoreHistory?: boolean
	overrideDuplicates?: boolean
	excludeTaskId?: number
	excludeHistoryId?: number
}

export type UrlAdmissionDecision =
	| { allowed: true; keys: string[]; historyOverridden: boolean }
	| { allowed: false; keys: string[]; reasons: DuplicateReason[] }

const BLOCKING_TASK_STATES = ['queued', 'paused', 'downloading', 'saving'] as const
export type BlockingTransientTaskState = typeof BLOCKING_TASK_STATES[number]

/** Facts the adapters observe for one candidate. */
export interface AdmissionFacts {
	/** Blocking live-task states that match the candidate. */
	states: readonly BlockingTransientTaskState[]
	/** True when another entry with the same URL is being reserved right now. */
	inFlight: boolean
	/** Blocking persisted history statuses that match the candidate. */
	statuses: readonly HistoryRecordStatus[]
	/** True when a completion is not yet confirmed in persisted history. */
	completionUnconfirmed: boolean
}

/** Everything one admission decision needs, passed as a single argument. */
export interface AdmissionRequest {
	keys: string[]
	facts: AdmissionFacts
	options?: UrlAdmissionOptions
}

/**
 * Stateless admission policy: every decision is a pure function of its arguments,
 * so one instance serves any number of decisions.
 */
export class AdmissionPolicy {
	decide(request: AdmissionRequest): UrlAdmissionDecision {
		const { keys, facts, options } = request
		const reasons = this.reasonsFor(facts)
		const bypassed = this.bypassedReasons(reasons, options)
		const blocking = reasons.filter(reason => !bypassed.includes(reason))
		if (blocking.length) {
			return { allowed: false, keys, reasons: blocking }
		}
		const historyOverridden = Boolean(
			options?.ignoreHistory && !options?.overrideDuplicates &&
			bypassed.some(reason => this.isHistoryOnly(reason)),
		)
		return { allowed: true, keys, historyOverridden }
	}

	private reasonsFor(facts: AdmissionFacts): DuplicateReason[] {
		const reasons = transientReasons(facts.states, facts.inFlight)
		const historyReasons: DuplicateReason[] = BLOCKING_HISTORY_STATUSES
			.filter(status => facts.statuses.includes(status))
			.map(status => ({ kind: 'history', status }))
		if (facts.completionUnconfirmed) {
			historyReasons.push({ kind: 'retained-completion' })
		}
		return [...reasons, ...historyReasons]
	}

	private bypassedReasons(
		reasons: readonly DuplicateReason[],
		options?: UrlAdmissionOptions,
	): readonly DuplicateReason[] {
		if (options?.overrideDuplicates) return reasons
		if (options?.ignoreHistory) return reasons.filter(reason => this.isHistoryOnly(reason))
		return []
	}

	/**
	 * Reasons that the history-only option (`ignoreHistory`) can bypass: download
	 * history records and retained completions. Live tasks and in-flight claims
	 * are never bypassed by it.
	 */
	private isHistoryOnly(reason: DuplicateReason): boolean {
		return reason.kind === 'history' || reason.kind === 'retained-completion'
	}
}

interface TransientKeySnapshot {
	activeKeys: Map<string, Set<BlockingTransientTaskState>>
	unpersistedCompletions: string[][]
	completedFallbackKeys: Set<string>
}

function isBlockingTransientState(state: TransientTaskState): state is BlockingTransientTaskState {
	return BLOCKING_TASK_STATES.some(blocking => blocking === state)
}

function transientReasons(states: readonly BlockingTransientTaskState[], inFlight: boolean): DuplicateReason[] {
	const reasons: DuplicateReason[] = BLOCKING_TASK_STATES
		.filter(state => states.includes(state))
		.map(state => ({ kind: 'task', state }))
	if (inFlight) reasons.push({ kind: 'in-flight' })
	return reasons
}

function matchingStates(keys: readonly string[], snapshot: TransientKeySnapshot): BlockingTransientTaskState[] {
	return keys.flatMap(key => [...(snapshot.activeKeys.get(key) ?? [])])
}

/** Keeps admission options only when one of them changes admission. */
export function admissionOptionsFor(options?: TaskAdmissionOptions): TaskAdmissionOptions | undefined {
	return options?.ignoreHistory || options?.overrideDuplicates ? options : undefined
}

/**
 * Standalone, decoupled duplicate-URL admission policy engine.
 *
 * Depends only on abstract transient-queue and persistent-history adapters,
 * with no coupling to IndexedDB, Task classes, or WebExtension APIs.
 */
export class DuplicateUrlGuard {
	private readonly policy = new AdmissionPolicy()

	/** Reference counts per URL key, so each claim releases only its own hold. */
	private readonly inFlightKeys = new Map<string, number>()

	constructor(
		private readonly transientSource: TransientTaskSource,
		private readonly historySource: PersistentHistorySource,
		private readonly onHistoryError?: (error: unknown) => void,
		private readonly options?: DuplicateUrlGuardOptions,
	) { }

	private shouldNormalizeRepeatedQuery(): boolean {
		return Boolean(this.options?.normalizeRepeatedQuery?.())
	}

	normalizeCandidateKeys(
		candidate: Readonly<UrlAdmissionCandidate>,
		normalized = this.shouldNormalizeRepeatedQuery(),
	): string[] {
		return getTaskURLMatchingKeys(
			candidate,
			normalized ? { normalizeRepeatedQuery: true } : undefined,
		)
	}

	private snapshotTransientKeys(
		excludeTaskId?: number,
		normalized = this.shouldNormalizeRepeatedQuery(),
	): TransientKeySnapshot {
		const activeKeys = new Map<string, Set<BlockingTransientTaskState>>()
		const unpersistedCompletions: string[][] = []
		const completedFallbackKeys = new Set<string>()

		for (const task of this.transientSource.getTasks()) {
			if (excludeTaskId !== undefined && task.id === excludeTaskId) continue
			const keys = this.normalizeCandidateKeys(task, normalized)
			if (!keys.length) continue
			if (isBlockingTransientState(task.state)) {
				for (const key of keys) {
					const states = activeKeys.get(key) ?? new Set<BlockingTransientTaskState>()
					states.add(task.state)
					activeKeys.set(key, states)
				}
			} else if (task.state === 'completed') {
				for (const key of keys) completedFallbackKeys.add(key)
				if (task.historyUnpersisted) unpersistedCompletions.push(keys)
			}
		}

		return { activeKeys, unpersistedCompletions, completedFallbackKeys }
	}

	/**
	 * Synchronous check against active transient tasks and in-flight reservations.
	 */
	hasTransientConflict(
		candidate: Readonly<UrlAdmissionCandidate>,
		options?: Pick<UrlAdmissionOptions, 'excludeTaskId'>,
	): boolean {
		return this.getTransientReasons(candidate, options).length > 0
	}

	getTransientReasons(
		candidate: Readonly<UrlAdmissionCandidate>,
		options?: Pick<UrlAdmissionOptions, 'excludeTaskId'>,
	): DuplicateReason[] {
		const normalized = this.shouldNormalizeRepeatedQuery()
		const keys = this.normalizeCandidateKeys(candidate, normalized)
		if (!keys.length) return []
		const snapshot = this.snapshotTransientKeys(options?.excludeTaskId, normalized)
		return transientReasons(matchingStates(keys, snapshot), keys.some(key => this.inFlightKeys.has(key)))
	}

	private async collectFacts(
		keys: string[],
		snapshot: TransientKeySnapshot,
		inFlight: boolean,
		options?: UrlAdmissionOptions,
		normalized = this.shouldNormalizeRepeatedQuery(),
		preloadedHistory?: { matches: BlockingHistoryMatches; failed: boolean },
	): Promise<AdmissionFacts> {
		let matches: BlockingHistoryMatches = { statuses: [], downloadedKeys: [] }
		let historyFailed = false
		if (preloadedHistory) {
			matches = preloadedHistory.matches
			historyFailed = preloadedHistory.failed
		} else if (keys.length) {
			try {
				const lookupOptions: HistoryLookupOptions = {
					normalized,
					...(options?.excludeHistoryId !== undefined
						? { excludeHistoryId: options.excludeHistoryId }
						: {}),
				}
				matches = await this.historySource.findBlockingMatches(keys, lookupOptions)
			} catch (error) {
				historyFailed = true
				this.onHistoryError?.(error)
			}
		}

		const completionUnconfirmed = historyFailed
			? keys.some(key => snapshot.completedFallbackKeys.has(key))
			: snapshot.unpersistedCompletions.some(completionKeys =>
				completionKeys.some(key => keys.includes(key)) &&
				!completionKeys.some(key => matches.downloadedKeys.includes(key)))
		return { states: matchingStates(keys, snapshot), inFlight, statuses: matches.statuses, completionUnconfirmed }
	}

	private async evaluate(
		keys: string[],
		snapshot: TransientKeySnapshot,
		inFlight: boolean,
		options?: UrlAdmissionOptions,
		normalized = this.shouldNormalizeRepeatedQuery(),
		preloadedHistory?: { matches: BlockingHistoryMatches; failed: boolean },
	): Promise<UrlAdmissionDecision> {
		const facts = await this.collectFacts(keys, snapshot, inFlight, options, normalized, preloadedHistory)
		return this.policy.decide({ keys, facts, options })
	}

	/**
	 * Read-only admission check without reserving in-flight keys or creating tasks.
	 */
	async checkCandidate(
		candidate: Readonly<UrlAdmissionCandidate>,
		options?: UrlAdmissionOptions,
	): Promise<UrlAdmissionDecision> {
		const normalized = this.shouldNormalizeRepeatedQuery()
		const keys = this.normalizeCandidateKeys(candidate, normalized)
		const snapshot = this.snapshotTransientKeys(options?.excludeTaskId, normalized)
		const inFlight = keys.some(key => this.inFlightKeys.has(key))
		return this.evaluate(keys, snapshot, inFlight, options, normalized)
	}

	/**
	 * Concurrency-safe batch admission with synchronous reservation of all candidate URL keys
	 * before yielding to asynchronous history lookup or task creation.
	 */
	async admitBatch<T extends UrlAdmissionCandidate, R>(
		items: readonly T[],
		handlers: {
			create: (item: T, decision: Extract<UrlAdmissionDecision, { allowed: true }>) => Promise<R>
			onDuplicate: (item: T, decision: Extract<UrlAdmissionDecision, { allowed: false }>) => R
			onError: (item: T, error: unknown) => R
		},
		options?: UrlAdmissionOptions,
	): Promise<R[]> {
		if (!items.length) return []
		if (options?.overrideDuplicates && items.length !== 1) {
			const error = new Error('A duplicate override requires exactly one entry.')
			return items.map(item => handlers.onError(item, error))
		}
		const normalized = this.shouldNormalizeRepeatedQuery()
		const snapshot = this.snapshotTransientKeys(options?.excludeTaskId, normalized)

		// Reserve all candidate keys synchronously before any await.
		const prepared: Array<{ item: T; keys: string[]; inFlight: boolean; reservedKeys: string[] }> = []
		try {
			for (const item of items) {
				const keys = this.normalizeCandidateKeys(item, normalized)
				const inFlight = keys.some(key => this.inFlightKeys.has(key))
				const reservedKeys = inFlight && !options?.overrideDuplicates ? [] : keys
				this.reserve(reservedKeys)
				prepared.push({ item, keys, inFlight, reservedKeys })
			}
		} catch (error) {
			for (const entry of prepared) this.release(entry.reservedKeys)
			throw error
		}

		let batchHistoryPromise: Promise<{ matches: BlockingHistoryMatches[]; failed: boolean }> | undefined
		if (this.historySource.findBlockingMatchesBatch && prepared.some(entry => entry.keys.length > 0)) {
			const lookupOptions: HistoryLookupOptions = {
				normalized,
				...(options?.excludeHistoryId !== undefined
					? { excludeHistoryId: options.excludeHistoryId }
					: {}),
			}
			const batchLookup = this.historySource.findBlockingMatchesBatch.bind(this.historySource)
			batchHistoryPromise = (async () => {
				try {
					const matches = await batchLookup(prepared.map(entry => entry.keys), lookupOptions)
					return { matches, failed: false }
				} catch (error) {
					this.onHistoryError?.(error)
					return { matches: [], failed: true }
				}
			})()
		}

		return Promise.all(prepared.map(async ({ item, keys, inFlight, reservedKeys }, index): Promise<R> => {
			try {
				let preloaded: { matches: BlockingHistoryMatches; failed: boolean } | undefined
				if (batchHistoryPromise) {
					if (keys.length) {
						const batchResult = await batchHistoryPromise
						preloaded = batchResult.failed
							? { matches: { statuses: [], downloadedKeys: [] }, failed: true }
							: { matches: batchResult.matches[index] ?? { statuses: [], downloadedKeys: [] }, failed: false }
					} else {
						preloaded = { matches: { statuses: [], downloadedKeys: [] }, failed: false }
					}
				}
				const decision = await this.evaluate(keys, snapshot, inFlight, options, normalized, preloaded)
				if (!decision.allowed) {
					return handlers.onDuplicate(item, decision)
				}
				return await handlers.create(item, decision)
			} catch (error) {
				return handlers.onError(item, error)
			} finally {
				this.release(reservedKeys)
			}
		}))
	}

	private reserve(keys: readonly string[]): void {
		for (const key of keys) this.inFlightKeys.set(key, (this.inFlightKeys.get(key) ?? 0) + 1)
	}

	private release(keys: readonly string[]): void {
		for (const key of keys) {
			const count = (this.inFlightKeys.get(key) ?? 0) - 1
			if (count > 0) this.inFlightKeys.set(key, count)
			else this.inFlightKeys.delete(key)
		}
	}
}
