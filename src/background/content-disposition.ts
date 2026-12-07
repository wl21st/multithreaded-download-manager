import { FilenameMetadata } from "../common/task-data.js";
import { S } from "./settings.js";
import { decodeBytes, decodeURLFilename, percentBytes } from "../common/filename-encoding.js";

function parseExtended(value: string): FilenameMetadata | undefined {
	try {
		const match = /^([^']+)'[^']*'(.*)$/.exec(value)
		if (!match) return undefined
		const decoded = decodeBytes(percentBytes(match[2]), match[1])
		return decoded.name ? { ...decoded, source: 'filename*', decoded: true } : undefined
	} catch { return undefined }
}

export function parseURLEncodedFilename(value: string) {
	return decodeURLFilename(value, S, document.characterSet || 'UTF-8')
}

function parseWord(value: string) {
	const match = /^=\?([-\w]+)\?([bq])\?([^?]*)\?=$/i.exec(value)
	if (!match) throw new Error('Invalid encoded word')
	const [, encoding, kind, body] = match
	let bytes: number[]
	if (kind.toLowerCase() === 'b') {
		bytes = Array.from(atob(body), c => c.charCodeAt(0))
	} else {
		bytes = []
		for (let i = 0; i < body.length; i++) {
			if (body[i] === '=') {
				if (!/^[\da-f]{2}$/i.test(body.slice(i + 1, i + 3)))
					throw new Error('Invalid Q escape')
				bytes.push(parseInt(body.slice(i + 1, i + 3), 16))
				i += 2
			} else {
				const code = body.charCodeAt(i)
				if (code > 127) throw new Error('Invalid encoded word byte')
				bytes.push(body[i] === '_' ? 32 : code)
			}
		}
	}
	return decodeBytes(bytes, encoding)
}

function parseLegacy(value: string): FilenameMetadata {
	if (value.startsWith('=?')) {
		try {
			const words = value.trim().split(/\s+/).map(parseWord)
			return { name: words.map(w => w.name).join(''), source: 'filename',
				encoding: words.map(w => w.encoding).join(', '), decoded: true }
		} catch { }
	}
	// A decoded Unicode string is not an octet sequence. Never filter its characters.
	if (Array.from(value).some(c => c.codePointAt(0)! > 255))
		return { name: value, source: 'filename', encoding: 'unicode', decoded: true }
	const bytes = Array.from(value, c => c.charCodeAt(0))
	if (S.legacyFilenameDetectUTF8) {
		try { return { ...decodeBytes(bytes, 'UTF-8'), source: 'filename', decoded: true } }
		catch { }
	}
	try {
		return { ...decodeBytes(bytes, S.legacyFilenameEncoding ||
			document.characterSet || 'UTF-8'), source: 'filename', decoded: true }
	} catch {
		return { name: value, source: 'filename', encoding: 'unicode', decoded: true }
	}
}

export function parseContentDispositionFilename(header: string): FilenameMetadata | undefined {
	const parameters = /(?:^|;)\s*([^=;\s]+)\s*=\s*("(?:\\.|[^"\\])*"|[^;]*)/g
	let plain: FilenameMetadata | undefined
	let extended: FilenameMetadata | undefined
	for (let match: RegExpExecArray | null; (match = parameters.exec(header));) {
		let value = match[2].trim()
		if (value.startsWith('"') && value.endsWith('"'))
			value = value.slice(1, -1).replace(/\\(.)/g, '$1')
		if (!value) continue
		const key = match[1].toLowerCase()
		if (key === 'filename' && !plain) plain = parseLegacy(value)
		if (key === 'filename*' && !extended) extended = parseExtended(value)
	}
	if (extended && plain) extended.fallbackName = plain.name
	return extended || plain
}

export function parseContentDisposition(header: string) {
	return parseContentDispositionFilename(header)?.name
}
