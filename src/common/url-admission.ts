import { getTaskURLMatchingKeys } from './common.js'
import type { SkipInfo } from './task-data.js'

export type TransientTaskState =
	| 'downloading'
	| 'saving'
	| 'queued'
	| 'paused'
	| 'completed'
	| 'failed'

export type HistoryRecordStatus =
	| 'downloaded'
	| 'queued'
	| 'downloading'
	| 'paused'
	| 'failed'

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
	findBlockingStatus(
		urlKeys: readonly string[],
		options?: HistoryLookupOptions,
	): Promise<HistoryRecordStatus | undefined>
}

export interface UrlAdmissionOptions {
	ignoreHistory?: boolean
	excludeTaskId?: number
	excludeHistoryId?: number
}

export type UrlAdmissionBlockReason =
	| 'transient-active'
	| 'in-flight'
	| 'history'
	| 'completed-unpersisted'
	| 'completed-fallback'

export type UrlAdmissionDecision =
	| { allowed: true; keys: string[]; historyOverridden: boolean }
	| {
		allowed: false
		reason: UrlAdmissionBlockReason
		keys: string[]
		historyStatus?: HistoryRecordStatus
		taskState?: BlockingTransientTaskState
	}

export function toSkipInfo(
	decision: Extract<UrlAdmissionDecision, { allowed: false }>,
): SkipInfo {
	switch (decision.reason) {
		case 'transient-active':
			return { reason: 'task', taskState: decision.taskState!, overridable: false }
		case 'in-flight':
			return { reason: 'in-flight', overridable: false }
		case 'history':
			return { reason: 'history', historyStatus: decision.historyStatus as Exclude<HistoryRecordStatus, 'failed'> | undefined, overridable: true }
		case 'completed-unpersisted':
		case 'completed-fallback':
			return { reason: 'recent-completed', overridable: true }
	}
}

export type BlockingTransientTaskState = Extract<TransientTaskState, 'downloading' | 'saving' | 'queued' | 'paused'>

const TRANSIENT_STATE_PROGRESS: Record<BlockingTransientTaskState, number> = {
	queued: 0,
	paused: 1,
	downloading: 2,
	saving: 3,
}

interface TransientKeySnapshot {
	activeKeys: Map<string, BlockingTransientTaskState>
	unpersistedCompletedKeys: Set<string>
	completedFallbackKeys: Set<string>
}

function isBlockingTransientState(state: TransientTaskState): state is BlockingTransientTaskState {
	return (
		state === 'downloading' ||
		state === 'saving' ||
		state === 'queued' ||
		state === 'paused'
	)
}

function isBlockingHistoryRecordStatus(
	status: HistoryRecordStatus | undefined,
): status is Exclude<HistoryRecordStatus, 'failed'> {
	return (
		status === 'downloaded' ||
		status === 'queued' ||
		status === 'downloading' ||
		status === 'paused'
	)
}

function strongestActiveState(
	keys: readonly string[],
	snapshot: TransientKeySnapshot,
): BlockingTransientTaskState | undefined {
	let strongest: BlockingTransientTaskState | undefined
	for (const key of keys) {
		const state = snapshot.activeKeys.get(key)
		if (state && (!strongest || TRANSIENT_STATE_PROGRESS[state] > TRANSIENT_STATE_PROGRESS[strongest])) {
			strongest = state
		}
	}
	return strongest
}

/**
 * Standalone, decoupled duplicate-URL admission policy engine.
 *
 * Depends only on abstract transient-queue and persistent-history adapters,
 * with no coupling to IndexedDB, Task classes, or WebExtension APIs.
 */
export class DuplicateUrlGuard {
	private readonly inFlightKeys = new Set<string>()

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
		const activeKeys = new Map<string, BlockingTransientTaskState>()
		const unpersistedCompletedKeys = new Set<string>()
		const completedFallbackKeys = new Set<string>()

		for (const task of this.transientSource.getTasks()) {
			if (excludeTaskId !== undefined && task.id === excludeTaskId) continue
			const keys = this.normalizeCandidateKeys(task, normalized)
			if (!keys.length) continue
			if (isBlockingTransientState(task.state)) {
				for (const key of keys) {
					const current = activeKeys.get(key)
					if (!current || TRANSIENT_STATE_PROGRESS[task.state] > TRANSIENT_STATE_PROGRESS[current]) {
						activeKeys.set(key, task.state)
					}
				}
			} else if (task.state === 'completed') {
				for (const key of keys) {
					completedFallbackKeys.add(key)
					if (task.historyUnpersisted) unpersistedCompletedKeys.add(key)
				}
			}
		}

		return { activeKeys, unpersistedCompletedKeys, completedFallbackKeys }
	}

	/**
	 * Synchronous check against active transient tasks and in-flight reservations.
	 */
	hasTransientConflict(
		candidate: Readonly<UrlAdmissionCandidate>,
		options?: Pick<UrlAdmissionOptions, 'excludeTaskId'>,
	): boolean {
		const normalized = this.shouldNormalizeRepeatedQuery()
		const keys = this.normalizeCandidateKeys(candidate, normalized)
		if (!keys.length) return false
		if (keys.some(key => this.inFlightKeys.has(key))) return true
		const { activeKeys } = this.snapshotTransientKeys(options?.excludeTaskId, normalized)
		return keys.some(key => activeKeys.has(key))
	}

	private async evaluatePersistentAndCompleted(
		keys: string[],
		snapshot: TransientKeySnapshot,
		options?: UrlAdmissionOptions,
		normalized = this.shouldNormalizeRepeatedQuery(),
	): Promise<UrlAdmissionDecision> {
		const ignoreHistory = Boolean(options?.ignoreHistory)
		let blockedReason: Extract<UrlAdmissionBlockReason, 'history' | 'completed-unpersisted' | 'completed-fallback'> | undefined
		let historyStatus: HistoryRecordStatus | undefined

		if (keys.length) {
			try {
				const lookupOptions: HistoryLookupOptions = {
					normalized,
					...(options?.excludeHistoryId !== undefined
						? { excludeHistoryId: options.excludeHistoryId }
						: {}),
				}
				const matched = await this.historySource.findBlockingStatus(keys, lookupOptions)
				if (isBlockingHistoryRecordStatus(matched)) {
					blockedReason = 'history'
					historyStatus = matched
				} else if (keys.some(key => snapshot.unpersistedCompletedKeys.has(key))) {
					blockedReason = 'completed-unpersisted'
				}
			} catch (error) {
				this.onHistoryError?.(error)
				if (keys.some(key => snapshot.completedFallbackKeys.has(key))) {
					blockedReason = 'completed-fallback'
				}
			}
		}

		if (blockedReason && !ignoreHistory) {
			return {
				allowed: false,
				reason: blockedReason,
				keys,
				...(historyStatus ? { historyStatus } : {}),
			}
		}

		return {
			allowed: true,
			keys,
			historyOverridden: Boolean(blockedReason && ignoreHistory),
		}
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

		const activeState = strongestActiveState(keys, snapshot)
		if (activeState) {
			return { allowed: false, reason: 'transient-active', keys, taskState: activeState }
		}
		if (keys.some(key => this.inFlightKeys.has(key))) {
			return { allowed: false, reason: 'in-flight', keys }
		}
		return this.evaluatePersistentAndCompleted(keys, snapshot, options, normalized)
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
		const normalized = this.shouldNormalizeRepeatedQuery()
		const snapshot = this.snapshotTransientKeys(options?.excludeTaskId, normalized)

		return Promise.all(items.map(async (item): Promise<R> => {
			const keys = this.normalizeCandidateKeys(item, normalized)
			const activeState = strongestActiveState(keys, snapshot)
			if (activeState) {
				return handlers.onDuplicate(item, { allowed: false, reason: 'transient-active', keys, taskState: activeState })
			}
			if (keys.some(key => this.inFlightKeys.has(key))) {
				return handlers.onDuplicate(item, { allowed: false, reason: 'in-flight', keys })
			}

			for (const key of keys) this.inFlightKeys.add(key)
			try {
				const decision = await this.evaluatePersistentAndCompleted(keys, snapshot, options, normalized)
				if (!decision.allowed) {
					return handlers.onDuplicate(item, decision)
				}
				return await handlers.create(item, decision)
			} catch (error) {
				return handlers.onError(item, error)
			} finally {
				for (const key of keys) this.inFlightKeys.delete(key)
			}
		}))
	}
}
