import type { Settings } from "./settings.js";

export function decodeBytes(bytes: number[], encoding: string) {
	const decoder = new TextDecoder(encoding, { fatal: true })
	const name = decoder.decode(Uint8Array.from(bytes))
	if (name.includes('\uFFFD')) throw new Error('Invalid filename encoding')
	return { name, encoding: decoder.encoding }
}

export function percentBytes(value: string) {
	const result: number[] = []
	for (let i = 0; i < value.length; i++) {
		if (value[i] === '%') {
			if (!/^[\da-f]{2}$/i.test(value.slice(i + 1, i + 3)))
				throw new Error('Invalid percent escape')
			result.push(parseInt(value.slice(i + 1, i + 3), 16))
			i += 2
		} else {
			const code = value.charCodeAt(i)
			if (code > 255) throw new Error('Expected bytes, received Unicode')
			result.push(code)
		}
	}
	return result
}

export function decodeURLFilename(value: string, settings: Pick<Settings,
	'legacyFilenameDetectURLEncoded' | 'legacyFilenameDetectNonStandardURLEncoded' | 'legacyFilenameEncoding'>,
	fallbackEncoding: string,
) {
	if (settings.legacyFilenameDetectURLEncoded) {
		try { return decodeURIComponent(value) } catch { }
	}
	if (settings.legacyFilenameDetectNonStandardURLEncoded && /%[\da-f]{2}/i.test(value)) {
		try {
			return decodeBytes(percentBytes(value), settings.legacyFilenameEncoding || fallbackEncoding).name
		} catch { }
	}
	return value
}
