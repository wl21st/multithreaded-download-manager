import { isValidProtocolURL } from '../common/common.js'
import { resolvePlainClickFilenameTemplate } from '../common/filename-template.js'
import { CriticalSection } from '../util/promise.js'
import { filenameRequirementsInitialized, platformOS } from './filename-template.js'
import { localSettings, S } from './settings.js'
import { handleWebpageMenuAction, WEBPAGE_MENU_DOCUMENT_PATTERNS, WebpageMenuOutcome } from './webpage-menu.js'

export type OptionClickReply = { outcome: WebpageMenuOutcome['outcome']; reasons?: string[] }

/** Only duplicate replies carry reasons; every other outcome is reported by name alone. */
export function toOptionClickReply(result: WebpageMenuOutcome): OptionClickReply {
	return result.outcome === 'task-duplicate'
		? { outcome: result.outcome, reasons: result.reasons }
		: { outcome: result.outcome }
}

export async function setupOptionClickDownload(deps: Parameters<typeof handleWebpageMenuAction>[3]) {
	await filenameRequirementsInitialized
	if (platformOS !== 'mac') return

	const registrationQueue = new CriticalSection()
	let registration: browser.contentScripts.RegisteredContentScript | undefined
	const syncRegistration = () => {
		void registrationQueue.sync(async () => {
			const enabled = S.optionClickDownload === true || S.plainClickDownload === true
			if (enabled && !registration) {
				registration = await browser.contentScripts.register({
					matches: WEBPAGE_MENU_DOCUMENT_PATTERNS,
					js: [
						{ file: '/content/link-href-mutation-guard.js' },
						{ file: '/content/option-click-download.js' },
					],
					allFrames: true,
				})
			} else if (!enabled && registration) {
				await registration.unregister()
				registration = undefined
			}
		}).catch(error => console.error('Unable to update click download registration:', error))
	}
	localSettings.listen('optionClickDownload', syncRegistration, 'skip')
	localSettings.listen('plainClickDownload', syncRegistration)

	browser.runtime.onMessage.addListener((message: unknown, sender) => {
		const request = message as {
			type?: unknown
			action?: unknown
			url?: unknown
			ignoreHistory?: unknown
		} | null
		if (request?.type !== 'option-click-download' ||
			sender.id !== browser.runtime.id || !sender.tab || !isValidProtocolURL(sender.url) ||
			typeof request.url !== 'string' || !isValidProtocolURL(request.url)) return

		const action = request.action === 'options' ? 'options' : 'download'
		if (action === 'options' && S.optionClickDownload !== true) return
		if (action === 'download' && S.plainClickDownload !== true) return

		const ignoreHistory = request.ignoreHistory === true
		const filenameTemplate = action === 'download'
			? resolvePlainClickFilenameTemplate(S.plainClickFilenameMode)
			: undefined
		return handleWebpageMenuAction(action, {
			linkUrl: request.url,
			filenameTemplate,
			...(ignoreHistory ? { ignoreHistory: true } : {}),
		}, {
			url: sender.url,
			title: sender.tab.title,
		}, deps).then(toOptionClickReply)
	})
}
