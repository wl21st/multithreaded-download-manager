import { SimpleStorage } from "../util/storage.js"
import { remoteSettings, Settings } from "./settings.js"

export const CUSTOM_CSS_CACHE_KEY = 'customCSSCache'

export function syncCustomCSSCache(css: string) {
	try {
		if (css) localStorage.setItem(CUSTOM_CSS_CACHE_KEY, css)
		else localStorage.removeItem(CUSTOM_CSS_CACHE_KEY)
	} catch { }
}

export async function getCustomCSS() {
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

export interface CustomCSSMigrationOptions {
	currentCSS?: string
	migrated?: boolean
	save?: (patch: Partial<Settings>) => Promise<void>
}

let inFlightMigration: Promise<string> | undefined

export function migrateCustomCSSFromLegacyIDB(options: CustomCSSMigrationOptions = {}): Promise<string> {
	if (inFlightMigration) return inFlightMigration
	const promise = (async () => {
		let currentCSS = options.currentCSS
		let migrated = options.migrated
		if (currentCSS === undefined || migrated === undefined) {
			const loaded = await remoteSettings.load(['customCSS', 'customCSSMigrated'])
			if (currentCSS === undefined) currentCSS = loaded.customCSS
			if (migrated === undefined) migrated = loaded.customCSSMigrated
		}
		if (migrated) {
			const existing = String(currentCSS || '')
			syncCustomCSSCache(existing)
			return existing
		}

		let css = String(currentCSS || '')
		let canMarkMigrated = Boolean(css)
		if (!css) {
			try {
				css = String((await getCustomCSS()) || '')
				canMarkMigrated = true
			} catch { }
		}
		if (canMarkMigrated) {
			const save = options.save ?? (patch => remoteSettings.set(patch))
			await save({
				...(css ? { customCSS: css } : {}),
				customCSSMigrated: true,
			})
		}
		syncCustomCSSCache(css)
		return css
	})()
	inFlightMigration = promise
	promise.finally(() => {
		if (inFlightMigration === promise) inFlightMigration = undefined
	})
	return promise
}
