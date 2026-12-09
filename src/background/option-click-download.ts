import { isValidProtocolURL } from '../common/common.js'
import { CriticalSection } from '../util/promise.js'
import { filenameRequirementsInitialized, platformOS } from './filename-template.js'
import { localSettings, S } from './settings.js'
import { handleWebpageMenuAction, WEBPAGE_MENU_DOCUMENT_PATTERNS } from './webpage-menu.js'

export async function setupOptionClickDownload(deps: Parameters<typeof handleWebpageMenuAction>[3]) {
	await filenameRequirementsInitialized
	if (platformOS !== 'mac') return

	const registrationQueue = new CriticalSection()
	let registration: browser.contentScripts.RegisteredContentScript | undefined
	localSettings.listen('optionClickDownload', () => {
		void registrationQueue.sync(async () => {
			if (S.optionClickDownload === true && !registration) {
				registration = await browser.contentScripts.register({
					matches: WEBPAGE_MENU_DOCUMENT_PATTERNS,
					js: [{ file: '/content/option-click-download.js' }],
					allFrames: true,
				})
			} else if (S.optionClickDownload !== true && registration) {
				await registration.unregister()
				registration = undefined
			}
		}).catch(error => console.error('Unable to update Option-click download registration:', error))
	})

	browser.runtime.onMessage.addListener((message: unknown, sender) => {
		const request = message as { type?: unknown; url?: unknown } | null
		if (request?.type !== 'option-click-download' || S.optionClickDownload !== true ||
			sender.id !== browser.runtime.id || !sender.tab || !isValidProtocolURL(sender.url) ||
			typeof request.url !== 'string' || !isValidProtocolURL(request.url)) return

		return handleWebpageMenuAction('download', { linkUrl: request.url }, {
			url: sender.url,
			title: sender.tab.title,
		}, deps).then(result => result.outcome)
	})
}
