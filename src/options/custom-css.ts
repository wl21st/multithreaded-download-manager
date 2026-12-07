import { applyI18n } from "../util/webext/i18n.js";
import { remoteSettings } from "../common/settings.js";
import { migrateCustomCSSFromLegacyIDB, syncCustomCSSCache } from "../common/get-custom-css.js";

export async function initCustomCSSPage() {
	applyI18n()
	const textarea = document.getElementById('customCSS') as HTMLTextAreaElement
	const saveButton = document.getElementById('save') as HTMLButtonElement
	saveButton.disabled = true

	const loaded = await remoteSettings.load(['customCSS', 'customCSSMigrated'])
	const initialCSS = loaded.customCSSMigrated
		? String(loaded.customCSS || '')
		: await migrateCustomCSSFromLegacyIDB({
			currentCSS: loaded.customCSS,
			migrated: loaded.customCSSMigrated,
		})
	textarea.value = initialCSS

	textarea.addEventListener('input', () => { saveButton.disabled = false })
	saveButton.addEventListener('click', () => {
		const value = textarea.value
		syncCustomCSSCache(value)
		void remoteSettings.set({ customCSS: value, customCSSMigrated: true })
		saveButton.disabled = true
	})
	document.addEventListener('keydown', e => {
		if (e.ctrlKey && e.key === 's') {
			e.preventDefault()
			saveButton.click()
		}
	})
}

if (typeof document !== 'undefined' &&
	typeof document.getElementById === 'function' &&
	document.getElementById('customCSS')?.tagName === 'TEXTAREA' &&
	document.getElementById('save')?.tagName === 'BUTTON') {
	void initCustomCSSPage()
}
