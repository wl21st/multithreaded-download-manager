import {
	DEFAULT_SIMULTANEOUS_TASKS,
	HostDownloadLimit,
	normalizeHostnameRule,
	parsePositiveLimitInput,
	parseQueueLimitsOnStartup,
	QueueLimitValidationReason,
} from "../common/queue-limits.js";
import { CriticalSection } from "../util/promise.js";

export interface QueueLimitStorageBridge {
	load(): Promise<{ simultaneousTasks: unknown; hostDownloadLimits: unknown }>
	save(patch: { simultaneousTasks?: number; hostDownloadLimits?: HostDownloadLimit[] }): Promise<void>
}

type QueueLimitSavePatch = Parameters<QueueLimitStorageBridge['save']>[0]

export type QueueLimitEditResult =
	| { ok: true; globalLimit: number; hostRules: HostDownloadLimit[] }
	| { ok: false; reason: QueueLimitValidationReason; field: 'global' | 'host' | 'limit'; host?: string }

interface QueueLimitState {
	globalLimit: number
	hostRules: HostDownloadLimit[]
}

export class QueueLimitOptionsController {
	private globalLimit = DEFAULT_SIMULTANEOUS_TASKS
	private hostRules: HostDownloadLimit[] = []
	private readonly edits = new CriticalSection()

	constructor(private readonly bridge: QueueLimitStorageBridge) { }

	getState(): { globalLimit: number; hostRules: HostDownloadLimit[] } {
		return {
			globalLimit: this.globalLimit,
			hostRules: this.hostRules.map(rule => ({ ...rule })),
		}
	}

	async load(): Promise<{ globalLimit: number; hostRules: HostDownloadLimit[] }> {
		const raw = await this.bridge.load()
		const snapshot = parseQueueLimitsOnStartup(raw.simultaneousTasks, raw.hostDownloadLimits)
		this.globalLimit = snapshot.globalLimit
		this.hostRules = [...snapshot.hostLimits.entries()].map(([host, limit]) => ({ host, limit }))
		return this.getState()
	}

	updateGlobalLimit(rawInput: unknown): Promise<QueueLimitEditResult> {
		return this.edits.sync<QueueLimitEditResult>(async () => {
			const res = parsePositiveLimitInput(rawInput)
			if (!res.ok) {
				return { ok: false, reason: res.reason, field: 'global' }
			}
			return this.saveState('global', { simultaneousTasks: res.value }, {
				globalLimit: res.value,
				hostRules: this.hostRules,
			})
		})
	}

	addHostRule(rawHost: unknown, rawLimit: unknown): Promise<QueueLimitEditResult> {
		return this.edits.sync<QueueLimitEditResult>(async () => {
			const hostRes = normalizeHostnameRule(rawHost)
			if (!hostRes.ok) {
				return { ok: false, reason: hostRes.reason, field: 'host' }
			}
			const limitRes = parsePositiveLimitInput(rawLimit)
			if (!limitRes.ok) {
				return { ok: false, reason: limitRes.reason, field: 'limit' }
			}
			if (this.hostRules.some(rule => rule.host === hostRes.value)) {
				return { ok: false, reason: 'duplicate-hostname', field: 'host', host: hostRes.value }
			}
			const nextRules = [...this.hostRules.map(r => ({ ...r })), { host: hostRes.value, limit: limitRes.value }]
			return this.saveState('host', { hostDownloadLimits: nextRules }, {
				globalLimit: this.globalLimit,
				hostRules: nextRules,
			})
		})
	}

	editHostRule(currentHost: string, rawHost: unknown, rawLimit: unknown): Promise<QueueLimitEditResult> {
		return this.edits.sync<QueueLimitEditResult>(async () => {
			if (!this.hostRules.some(rule => rule.host === currentHost)) {
				return { ok: false, reason: 'invalid-hostname', field: 'host' }
			}
			const hostRes = normalizeHostnameRule(rawHost)
			if (!hostRes.ok) {
				return { ok: false, reason: hostRes.reason, field: 'host' }
			}
			const limitRes = parsePositiveLimitInput(rawLimit)
			if (!limitRes.ok) {
				return { ok: false, reason: limitRes.reason, field: 'limit' }
			}
			if (hostRes.value !== currentHost && this.hostRules.some(rule => rule.host === hostRes.value)) {
				return { ok: false, reason: 'duplicate-hostname', field: 'host', host: hostRes.value }
			}
			const nextRules = this.hostRules.map(rule =>
				rule.host === currentHost ? { host: hostRes.value, limit: limitRes.value } : { ...rule }
			)
			return this.saveState('host', { hostDownloadLimits: nextRules }, {
				globalLimit: this.globalLimit,
				hostRules: nextRules,
			})
		})
	}

	removeHostRule(host: string): Promise<QueueLimitEditResult> {
		return this.edits.sync<QueueLimitEditResult>(async () => {
			const nextRules = this.hostRules.filter(rule => rule.host !== host)
			if (nextRules.length === this.hostRules.length) {
				return { ok: false, reason: 'invalid-hostname', field: 'host' }
			}
			return this.saveState('host', { hostDownloadLimits: nextRules }, {
				globalLimit: this.globalLimit,
				hostRules: nextRules,
			})
		})
	}

	private async saveState(
		field: 'global' | 'host',
		patch: QueueLimitSavePatch,
		next: QueueLimitState,
	): Promise<QueueLimitEditResult> {
		try {
			await this.bridge.save(patch)
		} catch {
			return { ok: false, reason: 'save-failed', field }
		}
		this.globalLimit = next.globalLimit
		this.hostRules = next.hostRules
		return { ok: true, ...this.getState() }
	}
}
