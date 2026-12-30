import { FilenameOS, sanitizeFilenamePath } from "../common/filename-sanitize.js";
import { unicodeFormat } from "../common/filename-unicode.js";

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
