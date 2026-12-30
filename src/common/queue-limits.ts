export const DEFAULT_SIMULTANEOUS_TASKS = 10

export interface HostDownloadLimit {
	host: string
	limit: number
}

export interface QueueLimitsSnapshot {
	globalLimit: number
	hostLimits: Map<string, number>
}

export type QueueLimitValidationReason =
	| 'invalid-limit'
	| 'invalid-hostname'
	| 'duplicate-hostname'
	| 'save-failed'

export type QueueValidationResult<T> =
	| { ok: true; value: T }
	| { ok: false; reason: QueueLimitValidationReason; host?: string }

function stripTrailingRootDot(hostname: string): string {
	return hostname.endsWith('.') ? hostname.slice(0, -1) : hostname
}

/**
 * Parse a positive safe integer limit from numeric or strict decimal string input.
 */
export function parsePositiveLimitInput(raw: unknown): QueueValidationResult<number> {
	let parsed: number
	if (typeof raw === 'number') {
		parsed = raw
	} else if (typeof raw === 'string') {
		const trimmed = raw.trim()
		if (!/^\d+$/.test(trimmed)) {
			return { ok: false, reason: 'invalid-limit' }
		}
		parsed = Number(trimmed)
	} else {
		return { ok: false, reason: 'invalid-limit' }
	}
	if (!Number.isSafeInteger(parsed) || parsed < 1) {
		return { ok: false, reason: 'invalid-limit' }
	}
	return { ok: true, value: parsed }
}

/**
 * Validate a strict positive safe-integer limit at the settings/storage boundary.
 */
export function validatePositiveLimit(raw: unknown): QueueValidationResult<number> {
	if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 1) {
		return { ok: false, reason: 'invalid-limit' }
	}
	return { ok: true, value: raw }
}

/**
 * Validate and normalize an exact hostname rule using canonical URL parsing
 * (lowercase, punycode IDN, trailing DNS root dot stripped; no scheme, port, path, or wildcards).
 */
export function normalizeHostnameRule(raw: unknown): QueueValidationResult<string> {
	if (typeof raw !== 'string') {
		return { ok: false, reason: 'invalid-hostname' }
	}
	const trimmed = raw.trim()
	if (!trimmed) {
		return { ok: false, reason: 'invalid-hostname' }
	}
	if (/[\s/?#@*%\\]/.test(trimmed)) {
		return { ok: false, reason: 'invalid-hostname' }
	}

	const isBracketedIPv6 = trimmed.startsWith('[')
	let candidate = trimmed
	if (isBracketedIPv6) {
		if (!trimmed.endsWith(']') || trimmed.indexOf(']', 1) !== trimmed.length - 1) {
			return { ok: false, reason: 'invalid-hostname' }
		}
	} else {
		if (trimmed.includes(':')) {
			return { ok: false, reason: 'invalid-hostname' }
		}
		candidate = stripTrailingRootDot(trimmed)
		if (!candidate || candidate.startsWith('.') || candidate.includes('..')) {
			return { ok: false, reason: 'invalid-hostname' }
		}
	}

	let parsed: URL
	try {
		parsed = new URL(`http://${candidate}`)
	} catch {
		return { ok: false, reason: 'invalid-hostname' }
	}
	if (
		!parsed.hostname ||
		parsed.username !== '' ||
		parsed.password !== '' ||
		parsed.port !== '' ||
		parsed.pathname !== '/' ||
		parsed.search !== '' ||
		parsed.hash !== ''
	) {
		return { ok: false, reason: 'invalid-hostname' }
	}

	const canonical = stripTrailingRootDot(parsed.hostname)
	if (!canonical || (!isBracketedIPv6 && (canonical.startsWith('.') || canonical.includes('..')))) {
		return { ok: false, reason: 'invalid-hostname' }
	}
	return { ok: true, value: canonical }
}

/**
 * Extract the normalized hostname from a download URL for queue grouping.
 */
export function extractHostnameFromUrl(url?: string): string | undefined {
	if (!url) return undefined
	try {
		const parsed = new URL(url)
		const host = stripTrailingRootDot(parsed.hostname)
		return host || undefined
	} catch {
		return undefined
	}
}

export function validateHostLimitRules(raw: unknown): QueueValidationResult<HostDownloadLimit[]> {
	if (!Array.isArray(raw)) {
		return { ok: false, reason: 'invalid-hostname' }
	}
	const seen = new Set<string>()
	const rules: HostDownloadLimit[] = []
	for (const entry of raw) {
		if (!entry || typeof entry !== 'object') {
			return { ok: false, reason: 'invalid-hostname' }
		}
		const hostRes = normalizeHostnameRule((entry as Partial<HostDownloadLimit>).host)
		if (!hostRes.ok) return hostRes
		const limitRes = validatePositiveLimit((entry as Partial<HostDownloadLimit>).limit)
		if (!limitRes.ok) return limitRes
		if (seen.has(hostRes.value)) {
			return { ok: false, reason: 'duplicate-hostname', host: hostRes.value }
		}
		seen.add(hostRes.value)
		rules.push({ host: hostRes.value, limit: limitRes.value })
	}
	return { ok: true, value: rules }
}

/**
 * Parse stored settings at startup, resolving missing, blank, or invalid global
 * limits to 10 and ignoring malformed host-override collections.
 */
export function parseQueueLimitsOnStartup(
	rawGlobal: unknown,
	rawRules: unknown,
): QueueLimitsSnapshot {
	let globalLimit = DEFAULT_SIMULTANEOUS_TASKS
	if (typeof rawGlobal === 'number') {
		const res = validatePositiveLimit(rawGlobal)
		if (res.ok) globalLimit = res.value
	} else if (typeof rawGlobal === 'string' && rawGlobal.trim() !== '') {
		const res = parsePositiveLimitInput(rawGlobal)
		if (res.ok) globalLimit = res.value
	}

	const hostLimits = new Map<string, number>()
	const rulesRes = validateHostLimitRules(rawRules)
	if (rulesRes.ok) {
		for (const rule of rulesRes.value) {
			hostLimits.set(rule.host, rule.limit)
		}
	}
	return { globalLimit, hostLimits }
}

/**
 * Validate a live settings update against the current valid snapshot.
 * If any supplied field is invalid, returns null so the previous valid config stays in effect.
 */
export function validateQueueLimitsUpdate(
	current: QueueLimitsSnapshot,
	changes: {
		hasGlobal: boolean
		rawGlobal?: unknown
		hasHostRules: boolean
		rawHostRules?: unknown
	},
): QueueLimitsSnapshot | null {
	let globalLimit = current.globalLimit
	if (changes.hasGlobal) {
		const globalRes = validatePositiveLimit(changes.rawGlobal)
		if (!globalRes.ok) return null
		globalLimit = globalRes.value
	}

	let hostLimits = new Map(current.hostLimits)
	if (changes.hasHostRules) {
		const rulesRes = validateHostLimitRules(changes.rawHostRules)
		if (!rulesRes.ok) return null
		hostLimits = new Map(rulesRes.value.map(r => [r.host, r.limit]))
	}

	return { globalLimit, hostLimits }
}

export function resolveEffectiveHostLimit(
	snapshot: QueueLimitsSnapshot,
	host?: string,
): number {
	if (host !== undefined) {
		const override = snapshot.hostLimits.get(host)
		if (override !== undefined) return override
	}
	return snapshot.globalLimit
}
