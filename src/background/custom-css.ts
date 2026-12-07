import { remoteSettings } from "../common/settings.js"
import { SimpleStorage } from "../util/storage.js"
import { localSettings } from "./settings.js"

export const CUSTOM_CSS_CACHE_KEY = 'customCSSCache'

function syncCustomCSSCache(css: string) {
	try {
		if (css) localStorage.setItem(CUSTOM_CSS_CACHE_KEY, css)
		else localStorage.removeItem(CUSTOM_CSS_CACHE_KEY)
	} catch { }
}

localSettings.listen('customCSS', css => syncCustomCSSCache(css || ''), 'skip')

async function readLegacyCustomCSS() {
	if (typeof indexedDB.databases === 'function') {
		try {
			const dbs = await indexedDB.databases()
			if (Array.isArray(dbs) && !dbs.some(db => db.name === 'etc'))
				return undefined
		} catch { }
	}
	const etcDB = await SimpleStorage.create('etc')
	try {
		return await etcDB.get<string>('customCSS')
	} finally {
		etcDB.close()
	}
}

// Startup, page requests, and editor saves share this queue in the background.
let pending: Promise<unknown> = Promise.resolve()

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
	const result = pending.then(operation, operation)
	pending = result
	return result
}

async function persistCustomCSS(css: string) {
	await localSettings.post({ customCSS: css, customCSSMigrated: true })
	syncCustomCSSCache(css)
}

export function getCustomCSS() {
	return enqueue(async () => {
		const { customCSS, customCSSMigrated } =
			await remoteSettings.load(['customCSS', 'customCSSMigrated'])
		let css = customCSS || ''
		if (!customCSSMigrated) {
			if (!css) {
				try {
					css = await readLegacyCustomCSS() || ''
				} catch {
					// Leave migration pending so a transient IndexedDB failure can be retried.
					return css
				}
			}
			await persistCustomCSS(css)
		} else {
			syncCustomCSSCache(css)
		}
		return css
	})
}

export function setCustomCSS(css: string) {
	return enqueue(() => persistCustomCSS(css))
}
