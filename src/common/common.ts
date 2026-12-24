import { remoteProxy } from '../util/webext/remote.js';
import { collapseRepeatedQuerySuffixes } from './repeated-query-url-sanitizer.js';

export async function closeWindow() {
	if (!browser.windows /* Android */ ||
		(await browser.windows.getCurrent()).type === 'normal')
		return await browser.tabs.remove((await browser.tabs.getCurrent()).id!)
	await browser.windows.remove(browser.windows.WINDOW_ID_CURRENT)
}

export function escToCloseWindow() {
	document.addEventListener('keydown', event => {
		if (event.key === 'Escape') void closeWindow()
	})
}

export function isValidProtocol(protocol: string) {
	return ['http:', 'https:'].includes(protocol.toLowerCase())
}

export function isValidProtocolURL(url?: string) {
	try {
		return isValidProtocol(new URL(url || '').protocol)
	} catch { return false }
}

function isRFC3986UnreservedByte(code: number) {
	return (
		(code >= 0x41 && code <= 0x5A) || // A-Z
		(code >= 0x61 && code <= 0x7A) || // a-z
		(code >= 0x30 && code <= 0x39) || // 0-9
		code === 0x2D || // -
		code === 0x2E || // .
		code === 0x5F || // _
		code === 0x7E    // ~
	)
}

function normalizePercentEncoding(value: string) {
	return value.replace(/%[0-9a-fA-F]{2}/g, match => {
		const code = parseInt(match.slice(1), 16)
		return isRFC3986UnreservedByte(code)
			? String.fromCharCode(code)
			: match.toUpperCase()
	})
}

export interface URLMatchingKeyOptions {
	normalizeRepeatedQuery?: boolean
}

export function getURLMatchingKey(url?: string, options?: URLMatchingKeyOptions) {
	try {
		const parsed = new URL((url || '').trim())
		if (!isValidProtocol(parsed.protocol)) return undefined
		parsed.hash = ''
		parsed.pathname = normalizePercentEncoding(parsed.pathname)
		parsed.search = parsed.search ? normalizePercentEncoding(parsed.search) : ''
		if (options?.normalizeRepeatedQuery) {
			return collapseRepeatedQuerySuffixes(parsed.href).url
		}
		return parsed.href
	} catch { return undefined }
}

export function getTaskURLMatchingKeys(
	data: { submittedUrl?: string; url?: string },
	options?: URLMatchingKeyOptions,
): string[] {
	const keys: string[] = []
	for (const candidate of [data.submittedUrl, data.url]) {
		const key = getURLMatchingKey(candidate, options)
		if (key && !keys.includes(key)) keys.push(key)
	}
	return keys
}

export async function removeBrowserDownload(id: number) {
	try { await browser.downloads.cancel(id) } catch { }
	try { await browser.downloads.erase({ id }) } catch { }
}

export function toHyphenCase(s: string) {
	return s.replace(/[a-z][A-Z]/g, g => g[0] + '-' + g[1].toLowerCase())
}

export function formatSize(n: number,
	{ base = 1024, valueCap = 1000, separator = ' ' } = {}) {
	if (n === 0) return '0 '
	const sign = n < 0 ? (n = -n, '-') : ''
	const symbols = ['', 'K', 'M', 'G', 'T', 'P', 'E']
	let exp = Math.floor(Math.log(n) / Math.log(base))
	if (n / base ** exp >= valueCap) exp++
	exp = Math.max(0, Math.min(exp, symbols.length - 1))
	return sign + (n / base ** exp).toFixed(1) + separator + symbols[exp]
}

export function formatTimeSpan(seconds: number) {
	const value = Math.ceil(seconds)
	const hval = Math.floor(value / 3600),
		m = Math.floor((value % 3600) / 60) + '',
		s = (value % 60) + ''
	const cap = 10000
	if (hval >= cap) return `>${cap}h`
	return hval ? `${hval}:${m.padStart(2, '0')}:${s.padStart(2, '0')}` :
		`${m}:${s.padStart(2, '0')}`
}

let cachedPlatformOSPromise: Promise<browser.runtime.PlatformOs> | undefined
let cachedPlatformInfoFn: unknown

export function getPlatformOS(): Promise<browser.runtime.PlatformOs> {
	const fn = browser.runtime.getPlatformInfo
	if (!cachedPlatformOSPromise || cachedPlatformInfoFn !== fn) {
		cachedPlatformInfoFn = fn
		cachedPlatformOSPromise = fn()
			.then(({ os }) => os)
			.catch(() => 'win' as const)
	}
	return cachedPlatformOSPromise
}

export function movePlatformSubmitButtonWithOS(
	os: browser.runtime.PlatformOs,
	...nodes: Element[]
) {
	if (os !== 'win') return
	for (const node of nodes)
		node.parentNode!.insertBefore(node, node.previousElementSibling)
}

export async function movePlatformSubmitButton(...nodes: Element[]) {
	movePlatformSubmitButtonWithOS(await getPlatformOS(), ...nodes)
}

export function getBuiltinActionContentType(type: 'open' | 'save') {
	return `application/x.mdm-${type}.${location.host}`
}

export function cryptoRandomString(n = 12) {
	const alphabet = 'abcdefghijklmnopqrstuvwxyz'
	const maxValid = Math.floor(256 / alphabet.length) * alphabet.length
	const chars: string[] = []
	const buf = new Uint8Array(n)
	while (chars.length < n) {
		window.crypto.getRandomValues(buf)
		for (const v of buf) {
			if (v >= maxValid) continue
			chars.push(alphabet[v % alphabet.length])
			if (chars.length === n) break
		}
	}
	return chars.join('')
}

export const backgroundRemote =
	remoteProxy<import('../background/background').BackgroundRemote>('BackgroundRemote')