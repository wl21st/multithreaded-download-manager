import { openPopupWindow } from "./open-window.js";
import { S, localSettings } from "./settings.js";
import { TaskData } from "../common/task-data.js";
import { resolveFilenameTemplate } from "./filename-template.js";
import { parseContentDisposition } from "./content-disposition.js";
import { Task } from "./task.js";
import { CriticalSection } from "../util/promise.js";
import {
	getBuiltinActionContentType, cryptoRandomString, isValidProtocolURL
} from "../common/common.js";
import { repeatedQueryUrlSanitizer } from "../common/repeated-query-url-sanitizer.js";
import { WEBPAGE_MENU_DOCUMENT_PATTERNS } from "./webpage-menu.js";

type OnHeadersReceivedDetails = Parameters<Parameters<
	typeof browser.webRequest.onHeadersReceived.hasListener>[0]>[0]
type BlockingResponse = browser.webRequest.BlockingResponse

const CONTENT_TYPE_EXCLUDES = new Set([
	'x-xpinstall', 'x-shockwave-flash', 'json', 'xml',
	'javascript', 'x-javascript', 'ecmascript', 'x-ecmascript',
])

export function isContentTypeIncluded(type: string) {
	type = type.toLowerCase()
	if (S.monitorAudioFiles && type.startsWith('audio/')) return true
	if (S.monitorVideoFiles && type.startsWith('video/')) return true
	const PREFIX = 'application/'
	if (!type.startsWith(PREFIX)) return false
	type = type.slice(PREFIX.length)
	const plus = type.lastIndexOf('+')
	if (plus !== -1) type = type.slice(plus + 1)
	if (type === 'pdf' && !S.monitorPDFFiles) return false
	return !CONTENT_TYPE_EXCLUDES.has(type)
}

// Note: do not use another browser.runtime.onConnect in background page
const portListeners = new Map<string, (port: browser.runtime.Port) => void>()
browser.runtime.onConnect.addListener(async port => {
	const listener = portListeners.get(port.name)
	if (!listener) return
	portListeners.delete(port.name)
	listener(port)
})

type HttpHeader = browser.webRequest.HttpHeaders[number]

const cachedMarker = 'x-multithreaded-download-manager-cached-marker-' +
	cryptoRandomString()

const redirectedRequests = new Map<string, { submittedUrl: string, redirectedToGet: boolean }>()
const monitorFilter: browser.webRequest.RequestFilter = {
	urls: ['http://*/*', 'https://*/*'],
	types: ['main_frame', 'sub_frame'],
}

function forgetRedirect({ requestId }: { requestId: string }) {
	redirectedRequests.delete(requestId)
}

const trackRedirect: Parameters<typeof browser.webRequest.onBeforeRedirect.addListener>[0] =
	details => {
		const { requestId, url, redirectUrl, method, statusCode } = details
		if (!isValidProtocolURL(redirectUrl)) {
			forgetRedirect(details)
			return
		}
		const redirect = redirectedRequests.get(requestId)
		redirectedRequests.set(requestId, {
			submittedUrl: redirect?.submittedUrl ?? url,
			// Firefox can still report POST after the request was redirected with GET.
			redirectedToGet: Boolean(redirect?.redirectedToGet) ||
				(statusCode >= 301 && statusCode <= 303 && method.toLowerCase() !== 'get'),
		})
	}

async function resolveTabTitle(tabId: number): Promise<string | undefined> {
	if (tabId < 0) return undefined
	try {
		const tab = await browser.tabs.get(tabId)
		if (!tab || tab.url === 'about:blank') return undefined
		const title = (tab.title || '').trim()
		if (!title || title === 'about:blank') return undefined
		return title
	} catch { return undefined }
}

const monitorScriptQueue = new CriticalSection()
let monitorScriptRegistration: browser.contentScripts.RegisteredContentScript | undefined

function syncMonitorScriptRegistration(enabled: boolean) {
	if (typeof browser.contentScripts?.register !== 'function') return
	void monitorScriptQueue.sync(async () => {
		if (enabled && !monitorScriptRegistration) {
			monitorScriptRegistration = await browser.contentScripts.register({
				matches: WEBPAGE_MENU_DOCUMENT_PATTERNS,
				js: [
					{ file: '/content/link-href-mutation-guard.js' },
					{ file: '/content/monitor-href-restore.js' },
				],
				allFrames: true,
			})
		} else if (!enabled && monitorScriptRegistration) {
			await monitorScriptRegistration.unregister()
			monitorScriptRegistration = undefined
		}
	}).catch(error => console.error('Unable to update monitor href restore registration:', error))
}

function notifyMonitoredHrefRestore(
	tabId: number,
	frameId: number | undefined,
	url: string,
	submittedUrl: string,
	originalUrl: string,
) {
	if (tabId < 0 || typeof browser.tabs?.sendMessage !== 'function') return
	const options = frameId !== undefined ? { frameId } : undefined
	try {
		void Promise.resolve(browser.tabs.sendMessage(tabId, {
			type: 'mdm-restore-monitored-link-href',
			url,
			submittedUrl,
			originalUrl,
		}, options)).catch(() => { })
	} catch { }
}

export function monitorDownloadListener({
	requestId, method, url, originUrl, responseHeaders, statusCode, tabId, frameId, type,
}: OnHeadersReceivedDetails): BlockingResponse | Promise<BlockingResponse> {
	if (!(statusCode >= 200 && statusCode < 300)) return {}
	const redirect = redirectedRequests.get(requestId)
	if (method.toLowerCase() !== 'get' && !redirect?.redirectedToGet) return {}

	let contentTypeIncluded = false, acceptRanges = false
	let contentLength: number | undefined
	let contentDispositionHeader: HttpHeader | undefined
	let contentTypeHeader: HttpHeader | undefined
	let cachedMarkerHeader: HttpHeader | undefined

	for (const header of responseHeaders!) {
		const name = header.name.toLowerCase()
		if (name === 'content-disposition') {
			contentDispositionHeader = header
		} else if (name === 'content-length') {
			if (header.value && Number.isSafeInteger(Number(header.value))) {
				contentLength = Number(header.value)
				if (contentLength < S.monitorDownloadMinSize * 1024)
					return {}
			} else if (!S.monitorLinksWithoutRange)
				return {}
		} else if (name === 'content-type') {
			contentTypeHeader = header
			let contentType = header.value || ''
			const semicolon = contentType.indexOf(';')
			if (semicolon !== -1) contentType = contentType.slice(0, semicolon)
			contentType = contentType.trim()
			contentTypeIncluded = isContentTypeIncluded(contentType)
		} else if (name === 'accept-ranges') {
			acceptRanges = (header.value || '').toLowerCase() === 'bytes'
		} else if (name === cachedMarker) {
			cachedMarkerHeader = header
		}
	}
	if (contentLength === undefined) acceptRanges = false
	if (!acceptRanges && !S.monitorLinksWithoutRange) return {}
	const isAttachment = contentDispositionHeader && /attachment\b/i.test(
		(contentDispositionHeader.value || '').trimStart())
	if (!cachedMarkerHeader && !isAttachment && !contentTypeIncluded) return {}

	const normalizeUrls = S.normalizeRepeatedQueryUrls !== false
	const sanitizedUrl = normalizeUrls ? repeatedQueryUrlSanitizer.sanitize(url).url : url
	// A form action can redirect different submissions to different downloads.
	const rawSubmittedUrl = redirect && !redirect.redirectedToGet ? redirect.submittedUrl : url
	let submittedUrl = sanitizedUrl
	if (rawSubmittedUrl !== url) {
		submittedUrl = normalizeUrls ? repeatedQueryUrlSanitizer.sanitize(rawSubmittedUrl).url : rawSubmittedUrl
	}
	// First URL of a redirect chain, i.e. the one the clicked link pointed at.
	const originalUrl = redirect?.submittedUrl ?? url
	const paramData = { url: sanitizedUrl, referrer: originUrl || '' }
	const completeData = {
		...TaskData.default(), ...paramData,
		submittedUrl,
		substituteFilename: parseContentDisposition(
			contentDispositionHeader && contentDispositionHeader.value || '')
	}

	const closeBlankTab = async () => {
		try {
			if (!S.autoCloseBlankTab) return
			if (type !== 'main_frame' || tabId === -1) return
			const { url, windowId } = await browser.tabs.get(tabId)
			if (url !== 'about:blank') return
			if (browser.windows /* Android */ && (await browser.windows.get(
				windowId!, { populate: true })).tabs!.length <= 1) return
			await browser.tabs.remove(tabId)
		} catch { }
	}

	if (S.monitorDownloadType === 'downloadDirectly') {
		return resolveTabTitle(tabId)
			.then(tabTitle => Task.createAdmittedBatch([{
				...completeData,
				...(tabTitle ? { tabTitle } : {}),
			}]))
			.then(([result]) => {
				if (result.outcome === 'failed') {
					console.error('Failed to create monitored download:', result.error)
					return {}
				}
				notifyMonitoredHrefRestore(tabId, frameId, sanitizedUrl, submittedUrl, originalUrl)
				void closeBlankTab()
				return { cancel: true }
			})
	}

	const openPrompt = (tabTitle?: string): BlockingResponse | Promise<BlockingResponse> => {
		const resolvedCompleteData: TaskData = {
			...completeData,
			...(tabTitle ? { tabTitle } : {}),
		}
		const portName = `monitor-${encodeURIComponent(requestId)}`
		const popupURL = new URL(browser.runtime.getURL('dialog/edit.html'))
		const params = popupURL.searchParams
		params.set('portName', portName)
		for (const [key, value] of Object.entries(paramData)) params.set(key, value)
		if (submittedUrl !== sanitizedUrl) params.set('submittedUrl', submittedUrl)
		if (tabTitle) params.set('tabTitle', tabTitle)
		if (completeData.substituteFilename) {
			params.set('substituteFilename', completeData.substituteFilename)
		}
		params.set('filenameTemplate', resolveFilenameTemplate(resolvedCompleteData))
		if (contentLength !== undefined) params.set('totalSize', contentLength + '')
		if (!acceptRanges) params.set('noRange', '1')

		const setHeader = (name: string, value: string, header?: HttpHeader) => {
			if (header) {
				header.value = value
				header.binaryValue = undefined
			} else
				responseHeaders!.push({ name, value })
		}

		const result = new Promise<BlockingResponse>(resolve => {
			let timeoutId: ReturnType<typeof setTimeout> | undefined
			portListeners.set(portName, async port => {
				if (timeoutId !== undefined) clearTimeout(timeoutId)
				// Bug 1392067 fixed in Firefox 61 (onDisconnect not fired on close)
				port.onDisconnect.addListener(() => resolve({ cancel: true }))
				port.onMessage.addListener(({ action, type, filenameTemplate }: any) => {
					if (action === 'continue') {
						if (type === 'default') { resolve({}); return }
					}
					setHeader('Content-Type', getBuiltinActionContentType(type),
						contentTypeHeader)
					const filename = resolveFilenameTemplate(
						{ ...resolvedCompleteData, filenameTemplate })
					setHeader('Content-Disposition',
						`inline; filename*=UTF-8''${encodeURIComponent(filename)}`,
						contentDispositionHeader)
					setHeader(cachedMarker, '1', cachedMarkerHeader)
					resolve({ responseHeaders })
				})
			})
			timeoutId = setTimeout(() => { if (portListeners.delete(portName)) resolve({}) }, 15000)
		})
		result.then(({ cancel }) => {
			if (cancel) {
				notifyMonitoredHrefRestore(tabId, frameId, sanitizedUrl, submittedUrl, originalUrl)
				void closeBlankTab()
			}
		})

		openPopupWindow(popupURL.href)
		return result
	}

	return Task.isDuplicateUrl(completeData)
		.catch(error => {
			console.error('Failed to pre-check duplicate monitored download:', error)
			return false
		})
		.then(async isDuplicate => {
			if (isDuplicate) {
				await Task.notifyDuplicates(1)
				notifyMonitoredHrefRestore(tabId, frameId, sanitizedUrl, submittedUrl, originalUrl)
				void closeBlankTab()
				return { cancel: true }
			}
			const tabTitle = tabId >= 0 ? await resolveTabTitle(tabId) : undefined
			return openPrompt(tabTitle)
		})
}
localSettings.listen('monitorDownload', value => {
	const { onBeforeRedirect, onCompleted, onErrorOccurred, onHeadersReceived } =
		browser.webRequest
	if (value) {
		onBeforeRedirect.addListener(trackRedirect, monitorFilter)
		onCompleted.addListener(forgetRedirect, monitorFilter)
		onErrorOccurred.addListener(forgetRedirect, monitorFilter)
		onHeadersReceived.addListener(monitorDownloadListener, monitorFilter,
			['blocking', 'responseHeaders'])
		syncMonitorScriptRegistration(true)
	} else {
		onBeforeRedirect.removeListener(trackRedirect)
		onCompleted.removeListener(forgetRedirect)
		onErrorOccurred.removeListener(forgetRedirect)
		onHeadersReceived.removeListener(monitorDownloadListener)
		redirectedRequests.clear()
		syncMonitorScriptRegistration(false)
	}
})
