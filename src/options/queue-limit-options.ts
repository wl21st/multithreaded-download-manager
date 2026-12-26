import {
	DEFAULT_SIMULTANEOUS_TASKS,
	HostDownloadLimit,
	normalizeHostnameRule,
	parsePositiveLimitInput,
	parseQueueLimitsOnStartup,
	QueueLimitValidationReason,
} from "../common/queue-limits.js";

export interface QueueLimitStorageBridge {
	load(): Promise<{ simultaneousTasks: unknown; hostDownloadLimits: unknown }>
	save(patch: { simultaneousTasks?: number; hostDownloadLimits?: HostDownloadLimit[] }): Promise<void>
}

export type QueueLimitEditResult =
	| { ok: true; globalLimit: number; hostRules: HostDownloadLimit[] }
	| { ok: false; reason: QueueLimitValidationReason; field: 'global' | 'host' | 'limit'; host?: string }

export class QueueLimitOptionsController {
	private globalLimit = DEFAULT_SIMULTANEOUS_TASKS
	private hostRules: HostDownloadLimit[] = []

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

	async updateGlobalLimit(rawInput: unknown): Promise<QueueLimitEditResult> {
		const res = parsePositiveLimitInput(rawInput)
		if (!res.ok) {
			return { ok: false, reason: res.reason, field: 'global' }
		}
		this.globalLimit = res.value
		await this.bridge.save({ simultaneousTasks: res.value })
		return { ok: true, ...this.getState() }
	}

	async addHostRule(rawHost: unknown, rawLimit: unknown): Promise<QueueLimitEditResult> {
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
		this.hostRules = nextRules
		await this.bridge.save({ hostDownloadLimits: nextRules })
		return { ok: true, ...this.getState() }
	}

	async editHostRule(currentHost: string, rawHost: unknown, rawLimit: unknown): Promise<QueueLimitEditResult> {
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
		this.hostRules = nextRules
		await this.bridge.save({ hostDownloadLimits: nextRules })
		return { ok: true, ...this.getState() }
	}

	async removeHostRule(host: string): Promise<QueueLimitEditResult> {
		const nextRules = this.hostRules.filter(rule => rule.host !== host)
		if (nextRules.length === this.hostRules.length) {
			return { ok: false, reason: 'invalid-hostname', field: 'host' }
		}
		this.hostRules = nextRules
		await this.bridge.save({ hostDownloadLimits: nextRules })
		return { ok: true, ...this.getState() }
	}
}
