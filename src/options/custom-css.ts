import { applyI18n } from "../util/webext/i18n.js";
import { backgroundRemote } from "../common/common.js";

export async function initCustomCSSPage() {
	applyI18n()
	const textarea = document.getElementById('customCSS') as HTMLTextAreaElement
	const saveButton = document.getElementById('save') as HTMLButtonElement
	saveButton.disabled = true

	textarea.value = await backgroundRemote.getCustomCSS() ?? ''

	textarea.addEventListener('input', () => { saveButton.disabled = false })
	saveButton.addEventListener('click', async () => {
		const value = textarea.value
		saveButton.disabled = true
		try {
			await backgroundRemote.setCustomCSS(value)
		} catch (error) {
			saveButton.disabled = false
			console.error(error)
		}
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
