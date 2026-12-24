export interface RepeatedQuerySanitizeResult {
	url: string
	changed: boolean
	removedRepeats: number
}

export type RepeatedQuerySanitizerLogger = (message: string) => void

export function formatUrlForLog(rawUrl: string): string {
	try {
		const parsed = new URL(rawUrl)
		if (parsed.username || parsed.password) {
			parsed.username = ''
			parsed.password = ''
		}
		return parsed.href
	} catch {
		return rawUrl.replace(/\/\/[^/@\s]+@/, '//')
	}
}

export function collapseRepeatedQuerySuffixes(rawUrl: string): RepeatedQuerySanitizeResult {
	const trimmed = rawUrl.trim()
	if (!trimmed) {
		return { url: rawUrl, changed: false, removedRepeats: 0 }
	}

	let parsed: URL
	try {
		parsed = new URL(trimmed)
	} catch {
		return { url: rawUrl, changed: false, removedRepeats: 0 }
	}

	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		return { url: rawUrl, changed: false, removedRepeats: 0 }
	}

	if (parsed.search.length < 2 || !parsed.search.startsWith('?')) {
		return { url: rawUrl, changed: false, removedRepeats: 0 }
	}

	const segments = parsed.search.slice(1).split('?')
	if (segments.length < 2) {
		return { url: rawUrl, changed: false, removedRepeats: 0 }
	}

	let removedRepeats = 0
	while (
		segments.length >= 2 &&
		segments[segments.length - 1] !== '' &&
		segments[segments.length - 1] === segments[segments.length - 2]
	) {
		segments.pop()
		removedRepeats++
	}

	if (removedRepeats === 0) {
		return { url: rawUrl, changed: false, removedRepeats: 0 }
	}

	parsed.search = `?${segments.join('?')}`
	return {
		url: parsed.href,
		changed: true,
		removedRepeats,
	}
}

/**
 * Standalone, keyword-agnostic sanitizer that collapses consecutive identical
 * non-empty `?`-delimited trailing query segments in HTTP(S) URLs.
 */
export class RepeatedQueryUrlSanitizer {
	constructor(
		private readonly warn: RepeatedQuerySanitizerLogger = message => console.warn(message),
	) { }

	sanitize(rawUrl: string): RepeatedQuerySanitizeResult {
		const result = collapseRepeatedQuerySuffixes(rawUrl)
		if (!result.changed) {
			return result
		}

		const originalForLog = formatUrlForLog(rawUrl.trim())
		const sanitizedForLog = formatUrlForLog(result.url)
		const suffixLabel = result.removedRepeats === 1 ? 'suffix' : 'suffixes'
		this.warn(`[MDM] Collapsed ${result.removedRepeats} repeated query ${suffixLabel} in URL: ${originalForLog} -> ${sanitizedForLog}`)

		return result
	}
}

export const repeatedQueryUrlSanitizer = new RepeatedQueryUrlSanitizer()
