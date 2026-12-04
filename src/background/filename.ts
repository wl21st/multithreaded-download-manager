import { unicodeMark, unicodeFormat, unicodeSpace } from "../common/filename-unicode.js";

// Firefox downloads validates each component against its sanitizer. Keep this
// policy at the export boundary; native backends need their own policy.
export type FilenameOS = browser.runtime.PlatformOs
const utf8 = new TextEncoder()
export const filenameByteLength = (s: string) => utf8.encode(s).length

function hash(value: string) {
	let n = 2166136261
	for (const c of value) n = Math.imul(n ^ c.codePointAt(0)!, 16777619)
	return (n >>> 0).toString(16).padStart(8, '0')
}

function graphemes(value: string): string[] {
	const Segmenter = (Intl as any).Segmenter
	if (Segmenter) return Array.from(new Segmenter(undefined,
		{ granularity: 'grapheme' }).segment(value), (v: any) => v.segment)
	// Conservative fallback for supported Firefox versions without Segmenter.
	const hangul = (c: string) => {
		const n = c.codePointAt(0)!
		if ((n >= 0x1100 && n <= 0x115F) || (n >= 0xA960 && n <= 0xA97C)) return 'L'
		if ((n >= 0x1160 && n <= 0x11A7) || (n >= 0xD7B0 && n <= 0xD7C6)) return 'V'
		if ((n >= 0x11A8 && n <= 0x11FF) || (n >= 0xD7CB && n <= 0xD7FB)) return 'T'
		if (n >= 0xAC00 && n <= 0xD7A3) return (n - 0xAC00) % 28 === 0 ? 'LV' : 'LVT'
		return ''
	}
	const result: string[] = []
	let previous = ''
	for (const c of value) {
		const last = result[result.length - 1] || ''
		const h0 = hangul(previous || ' '), h1 = hangul(c)
		const joinsHangul = (h0 === 'L' && ['L', 'V', 'LV', 'LVT'].includes(h1)) ||
			(['LV', 'V'].includes(h0) && ['V', 'T'].includes(h1)) ||
			(['LVT', 'T'].includes(h0) && h1 === 'T')
		const joinsFlag = /^[\u{1F1E6}-\u{1F1FF}]$/u.test(last) && /[\u{1F1E6}-\u{1F1FF}]/u.test(c)
		if (result.length && ((unicodeMark.test(c) || /[\u{1F3FB}-\u{1F3FF}]/u.test(c)) || joinsHangul || joinsFlag))
			result[result.length - 1] += c
		else result.push(c)
		previous = c
	}
	return result
}

function truncate(value: string, budget: number, measure = filenameByteLength) {
	if (measure(value) <= budget) return value
	const last = value.slice(value.lastIndexOf('.'))
	const extension = /^\.[^\s.]{1,16}$/u.test(last) ? last : ''
	const suffix = '-' + hash(value) + extension
	const base = extension ? value.slice(0, -extension.length) : value
	let result = ''
	for (const cluster of graphemes(base)) {
		if (measure(result + cluster + suffix) > budget) break
		result += cluster
	}
	return result.replace(/[ .\u3000\u180E]+$/u, '') + suffix
}

function sanitizeComponent(value: string, os: FilenameOS, leaf: boolean) {
	let s = Array.from(value, c => {
		if (/[\x00-\x1F\x7F-\x9F\u2028\u2029]/u.test(c)) return '_'
		if (unicodeFormat.test(c) && c !== '\uFEFF') return '_'
		if ((unicodeSpace.test(c) || c === '\uFEFF') && c !== '\u3000') return ' '
		if (/[\uD800-\uDFFF]/u.test(c)) return '_'
		return c
	}).join('').replace(/[%\\/]/g, '_')
	if (os === 'win') s = s.replace(/[:*"?<>|]/g, c => `-_'_()_`[':*"?<>|'.indexOf(c)])
	else if (os === 'android') s = s.replace(/[:*"?<>|;,+=\[\]]/g,
		c => `-_'_()_  --()`[':*"?<>|;,+=[]'.indexOf(c)])
	else s = s.replace(/:/g, '-')
	// Replace edge characters rather than dropping meaningful surrounding text.
	s = s.replace(/^[ .\u3000\u180E]+|[ .\u3000\u180E]+$/gu, m => '_'.repeat(m.length))
	const dot = s.lastIndexOf('.')
	if (dot >= 0) {
		const base = s.slice(0, dot).replace(/[ .\u3000\u180E]+$/u, '_')
		const ext = leaf ? s.slice(dot).replace(/ /g, '') : s.slice(dot)
		s = base + ext
	}
	if (os === 'win') s = s.replace(
		/^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³]|CONIN\$|CONOUT\$)(?=\.|$)/i, '$&_')
	if (/\.(?:lnk|local|url|scf|desktop)$/i.test(s)) s += '.download'
	return truncate(s || '_', 230)
}

export function sanitizeFilenamePath(value: string, os: FilenameOS) {
	const raw: string[] = []
	for (const component of value.split(/[\\/]/)) {
		if (!component || component === '.') continue
		if (component === '..') { raw.pop(); continue }
		raw.push(component)
	}
	if (!raw.length) return 'Download'
	const parts = raw.map((v, i) => sanitizeComponent(v, os, i === raw.length - 1))
	const measure = os === 'win' ? (s: string) => s.length : filenameByteLength
	const pathBudget = os === 'win' ? 240 : 3800
	// Leave directory choices intact. Shorten components, never move destinations.
	while (measure(parts.join('/')) > pathBudget) {
		const i = parts.reduce((best, v, i) => measure(v) > measure(parts[best]) ? i : best, 0)
		const excess = measure(parts.join('/')) - pathBudget
		const budget = Math.max(26, measure(parts[i]) - excess)
		if (budget >= measure(parts[i])) throw new Error('Filename path exceeds export limits')
		const shortened = truncate(parts[i], budget, measure)
		if (measure(shortened) >= measure(parts[i])) throw new Error('Filename path exceeds export limits')
		parts[i] = shortened
	}
	return parts.join('/')
}

export function fallbackFilename(filename: string, taskId: number, os: FilenameOS, alternative?: string) {
	const parts = filename.split('/')
	const leaf = parts.pop() || ''
	const extension = leaf.match(/\.[a-z0-9]{1,16}$/i)?.[0] || ''
	const ascii = alternative && /^[\x20-\x7E]+$/.test(alternative) && /[a-z0-9]/i.test(alternative)
		? alternative.replace(/[\\/]/g, '_') : `download-${taskId}${extension}`
	return sanitizeFilenamePath([...parts, ascii].join('/'), os)
}

export function isFilenameRejection(error: unknown) {
	const message = typeof error === 'object' && error !== null && 'message' in error
		? String((error as Error).message) : ''
	return /^(?:filename must (?:not |be )|filename is (?:invalid|too long)|FILE_NAME_TOO_LONG$)/i.test(message)
		|| (typeof error === 'object' && error !== null &&
			'detail' in error && (error as { detail: unknown }).detail === 'FILE_NAME_TOO_LONG')
}

export function filenameDiagnostic(value: string) {
	return value.split('/').slice(0, 32).map(component => ({
		escaped: Array.from(component).slice(0, 256).map(c => {
			const n = c.codePointAt(0)!
			return n < 32 || n > 126 ? `\\u{${n.toString(16).toUpperCase()}}` : c
		}).join(''),
		codePoints: Array.from(component).slice(0, 256)
			.map(c => 'U+' + c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')),
	}))
}

export function hasMeaningfulFilename(value: string) { return /[^_.\-\s]/u.test(value) }

export function escapeFilenameControls(value: string) {
	return Array.from(value, c => unicodeFormat.test(c) || /[\x00-\x1F\x7F-\x9F\u2028\u2029]/u.test(c)
		? `\\u{${c.codePointAt(0)!.toString(16).toUpperCase()}}` : c).join('')
}
