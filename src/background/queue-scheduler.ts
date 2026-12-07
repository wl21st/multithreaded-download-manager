import {
	DEFAULT_SIMULTANEOUS_TASKS,
	QueueLimitsSnapshot,
	resolveEffectiveHostLimit,
} from "../common/queue-limits.js";

export type QueueStartIntent = 'download' | 'save'

export interface QueueReservation {
	readonly taskId: number
	readonly host?: string
	readonly token: symbol
}

interface ActiveReservation extends QueueReservation {
	stopping: boolean
}

export interface QueuedTaskEntry {
	readonly taskId: number
	host?: string
	intent: QueueStartIntent
	readonly queueOrder: number
}

export interface QueueSchedulerOptions {
	limits?: QueueLimitsSnapshot
	restoring?: boolean
	onDispatch: (entry: QueuedTaskEntry, reservation: QueueReservation) => void
}

export class DownloadQueueScheduler {
	private limits: QueueLimitsSnapshot
	private restoring: boolean
	private readonly onDispatch: (entry: QueuedTaskEntry, reservation: QueueReservation) => void
	private readonly pending: QueuedTaskEntry[] = []
	private readonly active = new Map<number, ActiveReservation>()
	private readonly activeByHost = new Map<string, number>()
	private draining = false
	private drainRequested = false

	constructor(options: QueueSchedulerOptions) {
		this.limits = options.limits
			? { globalLimit: options.limits.globalLimit, hostLimits: new Map(options.limits.hostLimits) }
			: { globalLimit: DEFAULT_SIMULTANEOUS_TASKS, hostLimits: new Map() }
		this.restoring = Boolean(options.restoring)
		this.onDispatch = options.onDispatch
	}

	getLimits(): QueueLimitsSnapshot {
		return {
			globalLimit: this.limits.globalLimit,
			hostLimits: new Map(this.limits.hostLimits),
		}
	}

	getActiveGlobalCount(): number {
		return this.active.size
	}

	getActiveHostCount(host: string): number {
		return this.activeByHost.get(host) ?? 0
	}

	isQueued(taskId: number): boolean {
		return this.pending.some(entry => entry.taskId === taskId)
	}

	isActive(taskId: number): boolean {
		return this.active.has(taskId)
	}

	getActiveReservation(taskId: number): QueueReservation | undefined {
		return this.active.get(taskId)
	}

	getQueuedEntries(): readonly QueuedTaskEntry[] {
		return this.pending.map(entry => ({ ...entry }))
	}

	setRestoring(restoring: boolean): void {
		this.restoring = restoring
		if (!restoring) {
			this.drain()
		}
	}

	enqueue(input: {
		taskId: number
		host?: string
		intent: QueueStartIntent
		queueOrder: number
	}): boolean {
		const active = this.active.get(input.taskId)
		if ((active && !active.stopping) || this.isQueued(input.taskId)) {
			return false
		}
		const entry: QueuedTaskEntry = {
			taskId: input.taskId,
			host: input.host,
			intent: input.intent,
			queueOrder: input.queueOrder,
		}
		// Maintain ascending queueOrder, breaking ties deterministically by taskId.
		let insertAt = this.pending.length
		while (insertAt > 0) {
			const prev = this.pending[insertAt - 1]
			if (
				prev.queueOrder < entry.queueOrder ||
				(prev.queueOrder === entry.queueOrder && prev.taskId <= entry.taskId)
			) {
				break
			}
			insertAt--
		}
		this.pending.splice(insertAt, 0, entry)
		this.drain()
		return true
	}

	updateQueuedHost(taskId: number, host?: string): boolean {
		const entry = this.pending.find(item => item.taskId === taskId)
		if (!entry) return false
		entry.host = host
		this.drain()
		return true
	}

	markStopping(taskId: number, token: symbol): boolean {
		const reservation = this.active.get(taskId)
		if (!reservation || reservation.token !== token) {
			return false
		}
		reservation.stopping = true
		return true
	}

	cancelQueued(taskId: number): boolean {
		const idx = this.pending.findIndex(entry => entry.taskId === taskId)
		if (idx === -1) return false
		this.pending.splice(idx, 1)
		return true
	}

	release(taskId: number, token: symbol): boolean {
		const reservation = this.active.get(taskId)
		if (!reservation || reservation.token !== token) {
			return false
		}
		this.active.delete(taskId)
		if (reservation.host !== undefined) {
			const prev = this.activeByHost.get(reservation.host) ?? 0
			if (prev <= 1) {
				this.activeByHost.delete(reservation.host)
			} else {
				this.activeByHost.set(reservation.host, prev - 1)
			}
		}
		this.drain()
		return true
	}

	updateLimits(nextLimits: QueueLimitsSnapshot): void {
		this.limits = {
			globalLimit: nextLimits.globalLimit,
			hostLimits: new Map(nextLimits.hostLimits),
		}
		this.drain()
	}

	drain(): void {
		if (this.restoring) return
		if (this.draining) {
			this.drainRequested = true
			return
		}
		this.draining = true
		try {
			do {
				this.drainRequested = false
				this.drainOnce()
			} while (this.drainRequested && !this.restoring)
		} finally {
			this.draining = false
		}
	}

	private drainOnce(): void {
		const skippedInPass = new Set<number>()
		while (this.active.size < this.limits.globalLimit) {
			const idx = this.pending.findIndex(entry => !skippedInPass.has(entry.taskId))
			if (idx === -1) break
			const entry = this.pending[idx]
			if (this.active.has(entry.taskId)) {
				skippedInPass.add(entry.taskId)
				continue
			}
			if (entry.host !== undefined) {
				const hostLimit = resolveEffectiveHostLimit(this.limits, entry.host)
				const hostUsed = this.activeByHost.get(entry.host) ?? 0
				if (hostUsed >= hostLimit) {
					skippedInPass.add(entry.taskId)
					continue
				}
			}

			// Remove and reserve both slots synchronously before dispatching.
			this.pending.splice(idx, 1)
			const reservation: ActiveReservation = {
				taskId: entry.taskId,
				host: entry.host,
				token: Symbol(`attempt-${entry.taskId}`),
				stopping: false,
			}
			this.active.set(entry.taskId, reservation)
			if (entry.host !== undefined) {
				this.activeByHost.set(entry.host, (this.activeByHost.get(entry.host) ?? 0) + 1)
			}
			try {
				this.onDispatch({ ...entry }, reservation)
			} catch (error) {
				this.release(entry.taskId, reservation.token)
				throw error
			}
		}
	}
}
