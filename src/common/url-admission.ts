import { getTaskURLMatchingKeys } from './common.js'
import type { DuplicateReason, TaskAdmissionOptions } from './task-data.js'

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
	policy?: AdmissionPolicy
}

export interface PersistentHistorySource {
	findBlockingStatuses(
		urlKeys: readonly string[],
		options?: HistoryLookupOptions,
	): Promise<readonly HistoryRecordStatus[]>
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

export type BlockingTransientTaskState = Extract<TransientTaskState, 'downloading' | 'saving' | 'queued' | 'paused'>

type BlockingHistoryStatus = Extract<DuplicateReason, { kind: 'history' }>['status']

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

/** Fixed rules of the admission policy, supplied once when the policy is constructed. */
export interface AdmissionPolicyConfig {
	/** Order in which live-task reasons are listed. */
	taskStateOrder: readonly BlockingTransientTaskState[]
	/** Order in which history reasons are listed. */
	historyStatusOrder: readonly BlockingHistoryStatus[]
}

export const DEFAULT_ADMISSION_POLICY_CONFIG: AdmissionPolicyConfig = {
	taskStateOrder: ['queued', 'paused', 'downloading', 'saving'],
	historyStatusOrder: ['downloaded', 'queued', 'downloading', 'paused'],
}

/** An order must list every required reason exactly once, or a reason could never block. */
function assertCompleteOrder(name: string, order: readonly string[], required: readonly string[]): void {
	const complete = order.length === required.length && required.every(item => order.includes(item))
	if (!complete) {
		throw new Error(`${name} must list each of ${required.join(', ')} exactly once`)
	}
}

/**
 * Stateless admission policy. Configure it once and reuse it: every decision is a
 * pure function of its arguments, so one instance serves any number of decisions.
 */
export class AdmissionPolicy {
	private readonly config: Readonly<AdmissionPolicyConfig>

	constructor(config: Partial<AdmissionPolicyConfig> = {}) {
		const taskStateOrder = [...(config.taskStateOrder ?? DEFAULT_ADMISSION_POLICY_CONFIG.taskStateOrder)]
		const historyStatusOrder = [...(config.historyStatusOrder ?? DEFAULT_ADMISSION_POLICY_CONFIG.historyStatusOrder)]
		assertCompleteOrder('taskStateOrder', taskStateOrder, DEFAULT_ADMISSION_POLICY_CONFIG.taskStateOrder)
		assertCompleteOrder('historyStatusOrder', historyStatusOrder, DEFAULT_ADMISSION_POLICY_CONFIG.historyStatusOrder)
		this.config = Object.freeze({
			taskStateOrder: Object.freeze(taskStateOrder),
			historyStatusOrder: Object.freeze(historyStatusOrder),
		})
	}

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
		const reasons: DuplicateReason[] = this.config.taskStateOrder
			.filter(state => facts.states.includes(state))
			.map(state => ({ kind: 'task', state }))
		if (facts.inFlight) reasons.push({ kind: 'in-flight' })

		const historyReasons: DuplicateReason[] = this.config.historyStatusOrder
			.filter(status => facts.statuses.includes(status))
			.map(status => ({ kind: 'history', status }))
		const confirmed = facts.statuses.includes('downloaded')
		if (!confirmed && facts.completionUnconfirmed) {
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
	private readonly policy: AdmissionPolicy

	private readonly inFlightKeys = new Set<string>()

	constructor(
		private readonly transientSource: TransientTaskSource,
		private readonly historySource: PersistentHistorySource,
		private readonly onHistoryError?: (error: unknown) => void,
		private readonly options?: DuplicateUrlGuardOptions,
	) {
		this.policy = options?.policy ?? new AdmissionPolicy()
	}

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
		const unpersistedCompletedKeys = new Set<string>()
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

	private async collectFacts(
		keys: string[],
		snapshot: TransientKeySnapshot,
		inFlight: boolean,
		options?: UrlAdmissionOptions,
		normalized = this.shouldNormalizeRepeatedQuery(),
	): Promise<AdmissionFacts> {
		const states = new Set<BlockingTransientTaskState>()
		for (const key of keys) {
			for (const state of snapshot.activeKeys.get(key) ?? []) states.add(state)
		}

		let statuses: readonly HistoryRecordStatus[] = []
		let historyFailed = false
		if (keys.length) {
			try {
				const lookupOptions: HistoryLookupOptions = {
					normalized,
					...(options?.excludeHistoryId !== undefined
						? { excludeHistoryId: options.excludeHistoryId }
						: {}),
				}
				statuses = await this.historySource.findBlockingStatuses(keys, lookupOptions)
			} catch (error) {
				historyFailed = true
				this.onHistoryError?.(error)
			}
		}

		const completionUnconfirmed = historyFailed
			? keys.some(key => snapshot.completedFallbackKeys.has(key))
			: keys.some(key => snapshot.unpersistedCompletedKeys.has(key))
		return { states: [...states], inFlight, statuses, completionUnconfirmed }
	}

	private async evaluate(
		keys: string[],
		snapshot: TransientKeySnapshot,
		inFlight: boolean,
		options?: UrlAdmissionOptions,
		normalized = this.shouldNormalizeRepeatedQuery(),
	): Promise<UrlAdmissionDecision> {
		const facts = await this.collectFacts(keys, snapshot, inFlight, options, normalized)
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
		const normalized = this.shouldNormalizeRepeatedQuery()
		const snapshot = this.snapshotTransientKeys(options?.excludeTaskId, normalized)

		return Promise.all(items.map(async (item): Promise<R> => {
			const keys = this.normalizeCandidateKeys(item, normalized)
			const inFlight = keys.some(key => this.inFlightKeys.has(key))
			const reservedKeys = inFlight ? [] : keys
			for (const key of reservedKeys) this.inFlightKeys.add(key)
			try {
				const decision = await this.evaluate(keys, snapshot, inFlight, options, normalized)
				if (!decision.allowed) {
					return handlers.onDuplicate(item, decision)
				}
				return await handlers.create(item, decision)
			} catch (error) {
				return handlers.onError(item, error)
			} finally {
				for (const key of reservedKeys) this.inFlightKeys.delete(key)
			}
		}))
	}
}
