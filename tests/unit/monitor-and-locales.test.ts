import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import * as vm from 'node:vm'
import { webextEnv, recorded } from '../helpers/webext-env.js'
import { localSettings } from '../../src/background/settings.js'
import { Task } from '../../src/background/task.js'
import { DownloadHistory } from '../../src/background/download-history.js'
import { TaskData } from '../../src/common/task-data.js'
import { describeDuplicateReason } from '../../src/common/duplicate-report.js'
import '../../src/background/multithreaded-task.js'
import {
	isContentTypeIncluded,
	monitorDownloadListener,
} from '../../src/background/monitor.js'

const require = createRequire(import.meta.url)
const CSON = require('cson')

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = fs.existsSync(path.resolve(__dirname, '../../src/_locales/en/messages.cson'))
	? path.resolve(__dirname, '../..')
	: path.resolve(__dirname, '../../..')

function makeDetails(overrides: Partial<Parameters<typeof monitorDownloadListener>[0]> = {}) {
	return {
		requestId: 'req-1',
		method: 'GET',
		url: 'https://example.com/files/archive.zip',
		originUrl: 'https://example.com/index.html',
		statusCode: 200,
		tabId: -1,
		type: 'main_frame' as const,
		timeStamp: Date.now(),
		responseHeaders: [
			{ name: 'Content-Type', value: 'application/zip' },
			{ name: 'Content-Length', value: String(2 * 1024 * 1024) },
			{ name: 'Accept-Ranges', value: 'bytes' },
		],
		...overrides,
	} as Parameters<typeof monitorDownloadListener>[0]
}

describe('src/background/monitor.ts', () => {
	afterEach(async () => {
		for (const task of [...(Task as any).list]) {
			task.remove()
		}
		await DownloadHistory.clear()
		await webextEnv.setStorage({
			monitorDownload: false,
			normalizeRepeatedQueryUrls: true,
			monitorDownloadType: 'askForOptions',
			monitorDownloadMinSize: 1024,
			monitorLinksWithoutRange: false,
			monitorPDFFiles: false,
			monitorAudioFiles: false,
			monitorVideoFiles: false,
		})
	})

	describe('isContentTypeIncluded', () => {
		it('includes standard binary application types and respects exclusions and toggles', async () => {
			await localSettings.initialization
			assert.equal(isContentTypeIncluded('application/zip'), true)
			assert.equal(isContentTypeIncluded('application/octet-stream'), true)
			assert.equal(isContentTypeIncluded('application/vnd.custom+zip'), true)

			// Exclusions
			assert.equal(isContentTypeIncluded('application/json'), false)
			assert.equal(isContentTypeIncluded('application/xml'), false)
			assert.equal(isContentTypeIncluded('application/atom+xml'), false)
			assert.equal(isContentTypeIncluded('application/javascript'), false)
			assert.equal(isContentTypeIncluded('application/x-xpinstall'), false)
			assert.equal(isContentTypeIncluded('text/html'), false)

			// Toggleable types
			assert.equal(isContentTypeIncluded('application/pdf'), false)
			assert.equal(isContentTypeIncluded('audio/mpeg'), false)
			assert.equal(isContentTypeIncluded('video/mp4'), false)

			await webextEnv.setStorage({
				monitorPDFFiles: true,
				monitorAudioFiles: true,
				monitorVideoFiles: true,
			})
			assert.equal(isContentTypeIncluded('application/pdf'), true)
			assert.equal(isContentTypeIncluded('audio/mpeg'), true)
			assert.equal(isContentTypeIncluded('video/mp4'), true)
		})
	})

	describe('monitorDownloadListener', () => {
		it('ignores non-2xx responses, small files, missing ranges, and non-downloadable MIME types', async () => {
			await localSettings.initialization
			await Task.initialization
			await webextEnv.setStorage({
				monitorDownloadType: 'downloadDirectly',
				monitorDownloadMinSize: 1024,
				monitorLinksWithoutRange: false,
			})

			assert.deepEqual(monitorDownloadListener(makeDetails({ statusCode: 404 })), {})
			assert.deepEqual(monitorDownloadListener(makeDetails({ statusCode: 304 })), {})
			assert.deepEqual(monitorDownloadListener(makeDetails({ method: 'POST' })), {})

			// Too small (< 1024 KiB)
			assert.deepEqual(monitorDownloadListener(makeDetails({
				responseHeaders: [
					{ name: 'Content-Type', value: 'application/zip' },
					{ name: 'Content-Length', value: '512000' },
					{ name: 'Accept-Ranges', value: 'bytes' },
				],
			})), {})

			// Missing Accept-Ranges: bytes when monitorLinksWithoutRange is false
			assert.deepEqual(monitorDownloadListener(makeDetails({
				responseHeaders: [
					{ name: 'Content-Type', value: 'application/zip' },
					{ name: 'Content-Length', value: String(2 * 1024 * 1024) },
				],
			})), {})

			// text/html without Content-Disposition: attachment
			assert.deepEqual(monitorDownloadListener(makeDetails({
				responseHeaders: [
					{ name: 'Content-Type', value: 'text/html; charset=utf-8' },
					{ name: 'Content-Length', value: String(2 * 1024 * 1024) },
					{ name: 'Accept-Ranges', value: 'bytes' },
				],
			})), {})
		})

		it('uses distinct download URLs for POST redirects from the same form', async () => {
			await localSettings.initialization
			await Task.initialization
			await webextEnv.setStorage({
				monitorDownload: true,
				monitorDownloadType: 'downloadDirectly',
				monitorDownloadMinSize: 1024,
				monitorLinksWithoutRange: true,
			})

			const createdPayloads: any[] = []
			const origCreate = Task.createAdmittedBatch
			Task.createAdmittedBatch = (async (dataList: any[]) => {
				const data = dataList[0]
				createdPayloads.push(data)
				return [{ outcome: 'created', taskId: createdPayloads.length }]
			}) as typeof Task.createAdmittedBatch

			try {
				// Content-Disposition: attachment triggers interception even for text/plain without range
				const resAttachment = await monitorDownloadListener(makeDetails({
					responseHeaders: [
						{ name: 'Content-Type', value: 'text/plain' },
						{ name: 'Content-Disposition', value: 'attachment; filename="notes.txt"' },
					],
				}))
				assert.deepEqual(resAttachment, { cancel: true })

				// Firefox can still report POST for the final response.
				const firstUrl = 'https://example.com/files/archive.zip'
				const secondUrl = 'https://example.com/files/report.zip'
				for (const [index, url] of [firstUrl, secondUrl].entries()) {
					const requestId = `post-redir-${index}`
					webextEnv.events.webRequestOnBeforeRedirect.dispatch({
						requestId,
						method: 'POST',
						statusCode: 302,
						url: 'https://example.com/post',
						redirectUrl: url,
					})
					assert.deepEqual(await monitorDownloadListener(makeDetails({
						requestId, method: 'POST', url,
					})), { cancel: true })
				}

				assert.equal(createdPayloads.length, 3)
				assert.equal(createdPayloads[0].substituteFilename, 'notes.txt')
				assert.deepEqual(createdPayloads.slice(1).map(data => data.submittedUrl), [firstUrl, secondUrl])
			} finally {
				Task.createAdmittedBatch = origCreate
			}
		})

		it('lets Firefox continue when direct task creation fails', async () => {
			await localSettings.initialization
			await Task.initialization
			await webextEnv.setStorage({ monitorDownloadType: 'downloadDirectly' })
			const origCreate = Task.createAdmittedBatch
			const originalError = console.error
			const errors: unknown[][] = []
			Task.createAdmittedBatch = async () => [{ outcome: 'failed', error: 'Task initialization failed' }]
			console.error = (...args) => { errors.push(args) }
			try {
				assert.deepEqual(await monitorDownloadListener(makeDetails()), {})
				assert.equal(errors[0][1], 'Task initialization failed')
			} finally {
				Task.createAdmittedBatch = origCreate
				console.error = originalError
			}
		})

		it('intercepts redirected duplicates using the first URL and reports them once', async () => {
			await localSettings.initialization
			await Task.initialization
			await webextEnv.setStorage({
				monitorDownload: true,
				monitorDownloadType: 'downloadDirectly',
				monitorDownloadMinSize: 1024,
				monitorLinksWithoutRange: true,
			})
			webextEnv.resetRecorded()
			const originalUrl = 'https://example.com/start'
			const intermediateUrl = 'https://example.com/intermediate'
			const details = makeDetails()
			const existing = await Task.create({
				...TaskData.default(),
				url: details.url,
				submittedUrl: originalUrl,
				state: 'paused',
			})
			for (const [url, redirectUrl] of [
				[originalUrl, intermediateUrl],
				[intermediateUrl, details.url],
			]) {
				webextEnv.events.webRequestOnBeforeRedirect.dispatch({
					...details, statusCode: 302, url, redirectUrl,
				})
			}
			const [response] = webextEnv.events.webRequestOnHeadersReceived.dispatch(details)
			assert.deepEqual(await response, { cancel: true })
			assert.equal((Task as any).list.length, 1)
			assert.equal(Task.get(existing.id), existing)
			assert.equal(recorded.notificationsCreateCalls.length, 1)
		})

		it('captures tabTitle from tabs.get while ignoring about:blank and unavailable tabs', async () => {
			await localSettings.initialization
			await Task.initialization
			await webextEnv.setStorage({
				monitorDownloadType: 'downloadDirectly',
				monitorDownloadMinSize: 1024,
				monitorLinksWithoutRange: true,
			})

			const origTabsGet = webextEnv.browser.tabs.get
			const origCreate = Task.createAdmittedBatch
			const createdPayloads: any[] = []
			Task.createAdmittedBatch = (async (dataList: any[]) => {
				createdPayloads.push(...dataList)
				return dataList.map((_, i) => ({ outcome: 'created', taskId: i + 1 }))
			}) as typeof Task.createAdmittedBatch

			try {
				webextEnv.browser.tabs.get = (async (id: number) => {
					if (id === 11) return { id: 11, windowId: 1, url: 'https://docs.example/index.html', title: 'Docs Index' }
					if (id === 12) return { id: 12, windowId: 1, url: 'about:blank', title: 'about:blank' }
					throw new Error('No tab')
				}) as typeof webextEnv.browser.tabs.get

				assert.deepEqual(await monitorDownloadListener(makeDetails({ tabId: 11 })), { cancel: true })
				assert.deepEqual(await monitorDownloadListener(makeDetails({ tabId: 12 })), { cancel: true })
				assert.deepEqual(await monitorDownloadListener(makeDetails({ tabId: 99 })), { cancel: true })

				assert.equal(createdPayloads.length, 3)
				assert.equal(createdPayloads[0].tabTitle, 'Docs Index')
				assert.equal(createdPayloads[1].tabTitle, undefined)
				assert.equal(createdPayloads[2].tabTitle, undefined)

				// askForOptions propagates tabTitle to edit.html params and resolved filenameTemplate
				await webextEnv.setStorage({
					monitorDownloadType: 'askForOptions',
					filenameTemplate: '%title - *name*',
				})
				webextEnv.resetRecorded()
				const blockingPromise = monitorDownloadListener(makeDetails({
					requestId: 'req-tab-prompt',
					tabId: 11,
					url: 'https://docs.example/guide.pdf',
				}))
				await new Promise(r => setTimeout(r, 10))
				assert.equal(recorded.windowsCreateCalls.length, 1)
				const popupUrl = new URL(recorded.windowsCreateCalls[0].url)
				assert.equal(popupUrl.searchParams.get('tabTitle'), 'Docs Index')
				assert.equal(popupUrl.searchParams.get('filenameTemplate'), 'Docs Index - guide.pdf')
				// Clean up port listener timeout by disconnecting or letting timeout expire? Wait: port timeout is 15s, so connect & disconnect!
				const portName = popupUrl.searchParams.get('portName')!
				let onDisconnectCb: (() => void) | undefined
				webextEnv.events.runtimeOnConnect.dispatch({
					name: portName,
					onDisconnect: { addListener: (fn: () => void) => { onDisconnectCb = fn } },
					onMessage: { addListener: () => { } },
				})
				await new Promise(r => setTimeout(r, 0))
				onDisconnectCb?.()
				assert.deepEqual(await blockingPromise, { cancel: true })

				// askForOptions forwards Content-Disposition substituteFilename alongside filenameTemplate
				webextEnv.resetRecorded()
				const cdPromise = monitorDownloadListener(makeDetails({
					requestId: 'req-cd-prompt',
					tabId: 11,
					url: 'https://docs.example/download?id=99',
					responseHeaders: [
						{ name: 'Content-Type', value: 'application/octet-stream' },
						{ name: 'Content-Length', value: '2097152' },
						{ name: 'Accept-Ranges', value: 'bytes' },
						{ name: 'Content-Disposition', value: 'attachment; filename="server-report.pdf"' },
					],
				}))
				await new Promise(r => setTimeout(r, 10))
				assert.equal(recorded.windowsCreateCalls.length, 1)
				const cdPopupUrl = new URL(recorded.windowsCreateCalls[0].url)
				assert.equal(cdPopupUrl.searchParams.get('tabTitle'), 'Docs Index')
				assert.equal(cdPopupUrl.searchParams.get('substituteFilename'), 'server-report.pdf')
				assert.equal(cdPopupUrl.searchParams.get('filenameTemplate'), 'Docs Index - server-report.pdf')
				let cdDisconnectCb: (() => void) | undefined
				webextEnv.events.runtimeOnConnect.dispatch({
					name: cdPopupUrl.searchParams.get('portName')!,
					onDisconnect: { addListener: (fn: () => void) => { cdDisconnectCb = fn } },
					onMessage: { addListener: () => { } },
				})
				await new Promise(r => setTimeout(r, 0))
				cdDisconnectCb?.()
				assert.deepEqual(await cdPromise, { cancel: true })
			} finally {
				webextEnv.browser.tabs.get = origTabsGet
				Task.createAdmittedBatch = origCreate
				await webextEnv.setStorage({ filenameTemplate: '*name*' })
			}
		})

		it('pre-checks duplicates in askForOptions mode before opening the prompt dialog, including redirects and history', async () => {
			await localSettings.initialization
			await Task.initialization
			await webextEnv.setStorage({
				monitorDownload: true,
				monitorDownloadType: 'askForOptions',
				monitorDownloadMinSize: 1024,
				monitorLinksWithoutRange: true,
			})

			// 1. Active queued task skips prompt dialog and cancels browser request
			const queuedUrl = 'https://example.com/files/already-queued.zip'
			const queuedTask = await Task.create({ ...TaskData.default(), url: queuedUrl, state: 'paused' })
			;(queuedTask.data as any).state = 'queued'
			webextEnv.resetRecorded()
			const queuedRes = await monitorDownloadListener(makeDetails({
				requestId: 'req-dup-queued',
				url: 'HTTPS://EXAMPLE.COM:443/files/already-queued.zip#frag',
			}))
			assert.deepEqual(queuedRes, { cancel: true })
			assert.equal(recorded.windowsCreateCalls.length, 0)
			assert.equal(recorded.notificationsCreateCalls.length, 1)
			assert.ok(recorded.notificationsCreateCalls[0].message.includes(
				describeDuplicateReason({ kind: 'task', state: 'queued' }),
			))
			assert.equal(recorded.notificationsCreateCalls[0].message.includes(queuedUrl), false)

			// 2. Downloaded history record (after task removal) skips prompt dialog
			const histUrl = 'https://example.com/files/in-history.zip'
			const doneTask = await Task.create({ ...TaskData.default(), url: histUrl, state: 'paused' })
			;(doneTask as any).update({ state: 'completed', completedDate: new Date() })
			doneTask.remove()
			webextEnv.resetRecorded()
			const histRes = await monitorDownloadListener(makeDetails({
				requestId: 'req-dup-history',
				url: histUrl,
			}))
			assert.deepEqual(histRes, { cancel: true })
			assert.equal(recorded.windowsCreateCalls.length, 0)
			assert.equal(recorded.notificationsCreateCalls.length, 1)

			// 3. Monitored redirect landing on an existing task's final URL skips prompt dialog
			const redirectTarget = 'https://cdn.example/files/shared-target.zip'
			await Task.create({ ...TaskData.default(), url: redirectTarget, state: 'paused' })
			webextEnv.resetRecorded()
			webextEnv.events.webRequestOnBeforeRedirect.dispatch({
				requestId: 'req-dup-redir',
				method: 'GET',
				statusCode: 302,
				url: 'https://example.com/go/shared',
				redirectUrl: redirectTarget,
			})
			const redirRes = await monitorDownloadListener(makeDetails({
				requestId: 'req-dup-redir',
				url: redirectTarget,
			}))
			assert.deepEqual(redirRes, { cancel: true })
			assert.equal(recorded.windowsCreateCalls.length, 0)
			assert.equal(recorded.notificationsCreateCalls.length, 1)

			// 4. Failed-only task still opens the prompt dialog
			const failedUrl = 'https://example.com/files/failed-retry.zip'
			const failedTask = await Task.create({ ...TaskData.default(), url: failedUrl, state: 'paused' })
			;(failedTask as any).update({ state: 'failed', error: 'net error' })
			webextEnv.resetRecorded()
			const failedPromptPromise = monitorDownloadListener(makeDetails({
				requestId: 'req-failed-open',
				url: failedUrl,
			}))
			await new Promise(r => setTimeout(r, 10))
			assert.equal(recorded.windowsCreateCalls.length, 1)
			const failedPopupUrl = new URL(recorded.windowsCreateCalls[0].url)
			let onDisconnectCb: (() => void) | undefined
			webextEnv.events.runtimeOnConnect.dispatch({
				name: failedPopupUrl.searchParams.get('portName')!,
				onDisconnect: { addListener: (fn: () => void) => { onDisconnectCb = fn } },
				onMessage: { addListener: () => { } },
			})
			await new Promise(r => setTimeout(r, 0))
			onDisconnectCb?.()
			assert.deepEqual(await failedPromptPromise, { cancel: true })
		})

		it('preserves original URLs while matching repeated-? query variants in direct and askForOptions monitor paths (M1)', async () => {
			await localSettings.initialization
			await Task.initialization
			await webextEnv.setStorage({
				monitorDownload: true,
				monitorDownloadType: 'downloadDirectly',
				monitorDownloadMinSize: 1024,
				monitorLinksWithoutRange: true,
			})
			const warnings: string[] = []
			const origWarn = console.warn
			console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')) }
			try {
				const cleanUrl = 'https://example.com/dl/1?submit=1'
				const compoundedUrl = 'https://example.com/dl/1?submit=1?submit=1'

				const res1 = await monitorDownloadListener(makeDetails({
					requestId: 'req-sanitize-1',
					url: compoundedUrl,
				}))
				assert.deepEqual(res1, { cancel: true })
				assert.equal((Task as any).list.length, 1)
				assert.equal((Task as any).list[0].data.url, compoundedUrl)
				assert.equal((Task as any).list[0].data.submittedUrl, compoundedUrl)
				assert.equal(warnings.length, 0)

				// Let the immediate helper-unavailable failure settle, then keep the task active
				const settleDeadline = Date.now() + 1000
				while ((Task as any).list[0].data.state !== 'failed' && Date.now() < settleDeadline) {
					await new Promise(r => setTimeout(r, 0))
				}
				assert.equal((Task as any).list[0].data.state, 'failed')
				;(Task as any).list[0].data.state = 'queued'

				// M1: direct path deduplicates single-suffix URL against existing compounded task
				webextEnv.resetRecorded()
				const directDupRes = await monitorDownloadListener(makeDetails({
					requestId: 'req-direct-dup',
					url: cleanUrl,
				}))
				assert.deepEqual(directDupRes, { cancel: true })
				assert.equal((Task as any).list.length, 1)
				assert.equal(recorded.notificationsCreateCalls.length, 1)

				// askForOptions path deduplicates compounded URL against existing compounded task
				await webextEnv.setStorage({ monitorDownloadType: 'askForOptions' })
				webextEnv.resetRecorded()
				const dupRes = await monitorDownloadListener(makeDetails({
					requestId: 'req-sanitize-dup',
					url: compoundedUrl,
				}))
				assert.deepEqual(dupRes, { cancel: true })
				assert.equal(recorded.windowsCreateCalls.length, 0)
				assert.equal(recorded.notificationsCreateCalls.length, 1)

				// askForOptions prompt receives original incoming URL when non-duplicate
				const newCompounded = 'https://example.com/dl/2?click=1?click=1'
				webextEnv.resetRecorded()
				const promptPromise = monitorDownloadListener(makeDetails({
					requestId: 'req-sanitize-prompt',
					url: newCompounded,
				}))
				await new Promise(r => setTimeout(r, 10))
				assert.equal(recorded.windowsCreateCalls.length, 1)
				const popupUrl = new URL(recorded.windowsCreateCalls[0].url)
				assert.equal(popupUrl.searchParams.get('url'), newCompounded)
				let onDisconnectCb: (() => void) | undefined
				webextEnv.events.runtimeOnConnect.dispatch({
					name: popupUrl.searchParams.get('portName')!,
					onDisconnect: { addListener: (fn: () => void) => { onDisconnectCb = fn } },
					onMessage: { addListener: () => { } },
				})
				await new Promise(r => setTimeout(r, 0))
				onDisconnectCb?.()
				assert.deepEqual(await promptPromise, { cancel: true })
			} finally {
				console.warn = origWarn
			}
		})

		it('keeps the original URLs in both monitor modes when normalization is off (M2)', async () => {
			await localSettings.initialization
			await Task.initialization
			webextEnv.resetRecorded()
			await webextEnv.setStorage({
				normalizeRepeatedQueryUrls: false,
				monitorDownloadType: 'downloadDirectly',
				monitorLinksWithoutRange: true,
			})
			const directSingle = 'https://example.com/dl/direct?click=1'
			const directUrl = `${directSingle}?click=1`
			assert.deepEqual(await monitorDownloadListener(makeDetails({ url: directUrl })), { cancel: true })
			assert.equal((Task as any).list[0].data.url, directUrl)
			assert.equal((Task as any).list[0].data.submittedUrl, directUrl)

			// M2: when OFF, single-suffix URL creates a new task alongside existing compounded task D
			;(Task as any).list[0].data.state = 'queued'
			assert.deepEqual(await monitorDownloadListener(makeDetails({
				requestId: 'req-direct-off-single',
				url: directSingle,
			})), { cancel: true })
			assert.equal((Task as any).list.length, 2)
			assert.ok((Task as any).list.some((t: any) => t.data.url === directSingle))
			assert.ok((Task as any).list.some((t: any) => t.data.url === directUrl))

			await webextEnv.setStorage({ monitorDownloadType: 'askForOptions' })
			const promptUrl = 'https://example.com/dl/prompt?click=1?click=1'
			const result = monitorDownloadListener(makeDetails({ requestId: 'req-no-normalization', url: promptUrl }))
			await new Promise(r => setTimeout(r, 10))
			const popupUrl = new URL(recorded.windowsCreateCalls[0].url)
			assert.equal(popupUrl.searchParams.get('url'), promptUrl)
			let disconnect: (() => void) | undefined
			webextEnv.events.runtimeOnConnect.dispatch({
				name: popupUrl.searchParams.get('portName'),
				onDisconnect: { addListener: (fn: () => void) => { disconnect = fn } },
				onMessage: { addListener: () => { } },
			})
			await new Promise(r => setTimeout(r, 0))
			assert.ok(disconnect)
			disconnect()
			assert.deepEqual(await result, { cancel: true })
		})

		it('registers cross-platform monitor restore scripts and dispatches restore messages on cancel', async () => {
			await localSettings.initialization
			await Task.initialization
			const origContentScripts = (webextEnv.browser as any).contentScripts
			const origSendMessage = (webextEnv.browser.tabs as any).sendMessage
			const registered: any[] = []
			let unregisteredCount = 0
			const tabMessages: Array<{ tabId: number; message: any; options: any }> = []

			;(webextEnv.browser as any).contentScripts = {
				register: async (opts: any) => {
					registered.push(opts)
					return { unregister: async () => { unregisteredCount++ } }
				},
			}
			;(webextEnv.browser.tabs as any).sendMessage = async (tabId: number, message: any, options: any) => {
				tabMessages.push({ tabId, message, options })
			}

			try {
				await webextEnv.setStorage({
					monitorDownload: true,
					monitorDownloadType: 'downloadDirectly',
					monitorDownloadMinSize: 1024,
					monitorLinksWithoutRange: true,
				})
				await new Promise(r => setTimeout(r, 10))
				assert.equal(registered.length, 1)
				assert.deepEqual(registered[0].js, [
					{ file: '/content/link-href-mutation-guard.js' },
					{ file: '/content/monitor-href-restore.js' },
				])
				assert.equal(registered[0].allFrames, true)

				// Direct download cancel sends restore message with frameId
				const directUrl = 'https://example.com/dl/direct?submit=1'
				assert.deepEqual(await monitorDownloadListener(makeDetails({
					requestId: 'req-restore-direct',
					tabId: 7,
					frameId: 3,
					url: directUrl,
				})), { cancel: true })
				assert.equal(tabMessages.length, 1)
				assert.deepEqual(tabMessages[0], {
					tabId: 7,
					message: {
						type: 'mdm-restore-monitored-link-href',
						url: directUrl,
						submittedUrl: directUrl,
						originalUrl: directUrl,
					},
					options: { frameId: 3 },
				})

				// GET redirect: message carries the pre-redirect URL the clicked link pointed at
				const redirectFrom = 'https://example.com/dl/redir?submit=1'
				const redirectTo = 'https://cdn.example/files/redir.zip'
				webextEnv.events.webRequestOnBeforeRedirect.dispatch({
					requestId: 'req-restore-redirect', method: 'GET', statusCode: 302,
					url: redirectFrom, redirectUrl: redirectTo,
				})
				assert.deepEqual(await monitorDownloadListener(makeDetails({
					requestId: 'req-restore-redirect', tabId: 9, frameId: 0, url: redirectTo,
				})), { cancel: true })
				const redirectMessage = tabMessages[tabMessages.length - 1].message
				assert.equal(redirectMessage.url, redirectTo)
				assert.equal(redirectMessage.originalUrl, redirectFrom)
				tabMessages.pop()

				// Keep task active so askForOptions duplicate pre-check triggers cancel
				;(Task as any).list.find((task: any) => task.data.url === directUrl).data.state = 'queued'
				await webextEnv.setStorage({ monitorDownloadType: 'askForOptions' })
				assert.deepEqual(await monitorDownloadListener(makeDetails({
					requestId: 'req-restore-dup',
					tabId: 7,
					frameId: 3,
					url: directUrl,
				})), { cancel: true })
				assert.equal(tabMessages.length, 2)
				assert.equal(tabMessages[1].message.type, 'mdm-restore-monitored-link-href')

				// Cancelled prompt also sends restore message
				const promptUrl = 'https://example.com/dl/prompt?submit=1'
				const promptPromise = monitorDownloadListener(makeDetails({
					requestId: 'req-restore-prompt',
					tabId: 8,
					frameId: 0,
					url: promptUrl,
				}))
				await new Promise(r => setTimeout(r, 10))
				const popupUrl = new URL(recorded.windowsCreateCalls[recorded.windowsCreateCalls.length - 1].url)
				let onDisconnectCb: (() => void) | undefined
				webextEnv.events.runtimeOnConnect.dispatch({
					name: popupUrl.searchParams.get('portName')!,
					onDisconnect: { addListener: (fn: () => void) => { onDisconnectCb = fn } },
					onMessage: { addListener: () => { } },
				})
				await new Promise(r => setTimeout(r, 0))
				onDisconnectCb?.()
				assert.deepEqual(await promptPromise, { cancel: true })
				assert.equal(tabMessages.length, 3)
				assert.equal(tabMessages[2].tabId, 8)
				assert.deepEqual(tabMessages[2].options, { frameId: 0 })

				// Uncancelled navigation (small file) does not send restore message
				assert.deepEqual(await monitorDownloadListener(makeDetails({
					requestId: 'req-uncancelled',
					tabId: 9,
					frameId: 0,
					responseHeaders: [
						{ name: 'Content-Type', value: 'text/html' },
					],
				})), {})
				assert.equal(tabMessages.length, 3)

				// Disabling monitorDownload unregisters scripts
				await webextEnv.setStorage({ monitorDownload: false })
				await new Promise(r => setTimeout(r, 10))
				assert.equal(unregisteredCount, 1)
			} finally {
				;(webextEnv.browser as any).contentScripts = origContentScripts
				;(webextEnv.browser.tabs as any).sendMessage = origSendMessage
			}
		})

		it('restores mutated DOM href in monitor-href-restore content script only when background cancels', async () => {
			const here = path.dirname(fileURLToPath(import.meta.url))
			const guardCode = fs.readFileSync(path.resolve(here, '../../src/content/link-href-mutation-guard.js'), 'utf-8')
			const restoreCode = fs.readFileSync(path.resolve(here, '../../src/content/monitor-href-restore.js'), 'utf-8')

			const warnings: string[] = []
			const docListeners: Array<{ type: string; fn: (e: any) => void; capture: boolean }> = []
			const winListeners: Array<{ type: string; fn: (e: any) => void }> = []
			const msgListeners: Array<(msg: any, sender: any) => void> = []

			class MockElement {
				baseURI = 'https://page.example/index.html'
				isConnected = true
				private attrs = new Map<string, string>()
				constructor(href?: string) {
					if (href !== undefined) this.attrs.set('href', href)
				}
				matches(sel: string) { return sel.includes('a[href]') ? this.attrs.has('href') : sel.includes('a') }
				hasAttribute(name: string) { return this.attrs.has(name) }
				getAttribute(name: string) { return this.attrs.get(name) ?? null }
				setAttribute(name: string, value: string) { this.attrs.set(name, String(value)) }
				removeAttribute(name: string) { this.attrs.delete(name) }
			}

			const context = vm.createContext({
				URL,
				Date,
				Element: MockElement,
				location: { href: 'https://page.example/index.html' },
				console: { warn: (msg: string) => warnings.push(msg) },
				setTimeout: () => 1,
				clearTimeout: () => { },
				browser: {
					runtime: {
						id: 'mdm@test',
						onMessage: {
							addListener: (fn: any) => msgListeners.push(fn),
							removeListener: (fn: any) => {
								const idx = msgListeners.indexOf(fn)
								if (idx !== -1) msgListeners.splice(idx, 1)
							},
						},
					},
					storage: {
						onChanged: { addListener: () => { } },
						local: { get: async () => ({ monitorDownload: true }) },
					},
				},
				window: {
					location: { href: 'https://page.example/index.html' },
					setTimeout: () => 1,
					addEventListener: (type: string, fn: any) => winListeners.push({ type, fn }),
					removeEventListener: (type: string, fn: any) => {
						const idx = winListeners.findIndex(l => l.type === type && l.fn === fn)
						if (idx !== -1) winListeners.splice(idx, 1)
					},
				},
				document: {
					addEventListener: (type: string, fn: any, capture = false) =>
						docListeners.push({ type, fn, capture: Boolean(capture) }),
					removeEventListener: (type: string, fn: any, capture = false) => {
						const idx = docListeners.findIndex(l => l.type === type && l.fn === fn && l.capture === Boolean(capture))
						if (idx !== -1) docListeners.splice(idx, 1)
					},
				},
			})

			vm.runInContext(guardCode, context)
			vm.runInContext(restoreCode, context)
			await new Promise(r => setTimeout(r, 0))

			const link = new MockElement('https://example.com/dl/1')
			const event = {
				type: 'click',
				isTrusted: true,
				defaultPrevented: false,
				cancelable: true,
				button: 0,
				ctrlKey: false,
				metaKey: false,
				altKey: false,
				shiftKey: false,
				composedPath: () => [link],
			}
			for (const l of [...docListeners]) if (l.type === 'click' && l.capture) l.fn(event)
			const clickedUrl = 'https://example.com/dl/1?submit=1?submit=1'
			link.setAttribute('href', clickedUrl)
			for (const l of [...docListeners]) if (l.type === 'click' && !l.capture) l.fn(event)
			for (const l of [...winListeners]) if (l.type === 'click') l.fn(event)

			// Before background cancel message, DOM href remains post-click value
			assert.equal(link.getAttribute('href'), clickedUrl)
			assert.equal(warnings.length, 0)

			// Foreign sender is ignored
			for (const fn of msgListeners) {
				fn({ type: 'mdm-restore-monitored-link-href', url: clickedUrl }, { id: 'other' })
			}
			assert.equal(link.getAttribute('href'), clickedUrl)

			// Redirected download: only originalUrl matches the clicked href
			for (const fn of msgListeners) {
				fn({
					type: 'mdm-restore-monitored-link-href',
					url: 'https://cdn.example/f.zip',
					submittedUrl: 'https://cdn.example/f.zip',
					originalUrl: clickedUrl,
				}, { id: 'mdm@test' })
			}
			assert.equal(link.getAttribute('href'), 'https://example.com/dl/1')
			assert.equal(warnings.length, 1)
		})
	})
})

describe('src/_locales/* parity', () => {
	const localesDir = path.join(REPO_ROOT, 'src/_locales')
	const en = CSON.parseCSONFile(path.join(localesDir, 'en/messages.cson')) as Record<string, { message: string }>
	const enKeys = Object.keys(en)
	const recoveryKeys = ['e_filenameRejected', 'e_saveRetained', 'i_filenameRepair',
		'i_filenameFallback', 'saveRecovery', 'originalFilename']
	const aboutKeys = ['about', 'version', 'changelog', 'changelogUnavailable', 'repository']
	const directStorageKeys = [
		'destinationSection', 'destinationMode', 'destinationModeSystemDownloads',
		'destinationModeExplicitFolder', 'destinationFirefoxNote', 'resolvedSystemDownloads',
		'destinationPathLabel', 'chooseFolder', 'destinationSubfolderLabel',
		'destinationSubfolderPlaceholder', 'destinationResolvedTarget', 'destinationValidWritable',
		'destinationValidating', 'helperStatus', 'helperStatusAvailable', 'helperStatusUnavailable',
		'helperTestRefresh', 'nativeHelperUnavailableBanner', 'e_legacyTransitionRequired',
		'legacyStorageNotice', 'migrateToDirectStorage', 'restartOnDirectStorage',
		'finishLegacyExport', 'confirmRestartLegacyDirect', 'destinationDisplay', 'storageAPIDirectFile',
	]
	const webpageMenuKeys = [
		'contextMenuTitle',
		'contextMenuTopLevel',
		'contextMenuDownloadNow',
		'contextMenuDownloadOptions',
		'contextMenuOpenManager',
		'contextMenuSubmenu',
		'addContextMenuToLinkDesc',
	]
	const queueLimitKeys = [
		'queueLimitsSection',
		'simultaneousTasksNote',
		'hostLimitsHeading',
		'hostLimitHostnamePlaceholder',
		'hostLimitValuePlaceholder',
		'hostLimitAdd',
		'hostLimitEmpty',
		'queueLimitInvalidNumber',
		'queueLimitInvalidHostname',
		'queueLimitDuplicateHostname',
		'queueLimitSaveFailed',
	]
	const filenameTemplateKeys = [
		'filenameTemplateSection',
		'filenameTemplatePreset',
		'filenameTemplatePattern',
		'filenameTemplatePatternPlaceholder',
		'filenameTemplatePreview',
		'filenameTemplateMissingTitleMode',
		'filenameMissingTitleStrip',
		'filenameMissingTitleEmpty',
		'filenameTemplatePlaceholdersHint',
		'filenamePresetDefault',
		'filenamePresetTitlePrefix',
		'filenamePresetTitleFolder',
		'filenamePresetHostFolder',
		'filenamePresetDatePrefix',
		'filenamePresetDateFolder',
		'filenamePresetCustom',
		'filenameTaskPresetPlaceholder',
		'filenameInsertPlaceholder',
		'filenameSuggestions',
		'filenameSuggestionCustom',
	]
	const panelUiKeys = [
		'skipConfirmDeleteFile',
		'skipConfirmRemoveTask',
		'emptyFilteredTasks',
		'taskFilterPlaceholder',
		'clearTaskFilter',
		'taskFilterHistory',
		'removeFilterHistoryItem',
		'clearFilterHistory',
		'selectionCount',
		'clearSelection',
		'searchFilename',
		'taskStateFilterLabel',
		'stateFilterAll',
		'stateFilterActive',
		'stateFilterPaused',
		'stateFilterCompleted',
		'stateFilterFailed',
	]
	const duplicateReportKeys = [
		'duplicateReasonTaskQueued', 'duplicateReasonTaskDownloading', 'duplicateReasonTaskSaving',
		'duplicateReasonTaskPaused', 'duplicateReasonInFlight', 'duplicateReasonHistory',
		'duplicateReasonRetainedCompletion', 'duplicateSkipGroupLine', 'duplicateSkipReview',
		'duplicateDownloadAnyway', 'duplicateApplyAnyway',
	]
	const baselineKeys = enKeys.filter(k =>
		!recoveryKeys.includes(k) && !aboutKeys.includes(k) &&
		!directStorageKeys.includes(k) && !webpageMenuKeys.includes(k) &&
		!queueLimitKeys.includes(k) &&
		!filenameTemplateKeys.includes(k) &&
		!panelUiKeys.includes(k) &&
		!duplicateReportKeys.includes(k)
	)
	const localeDirs = fs.readdirSync(localesDir, { withFileTypes: true })
		.filter((d: any) => d.isDirectory())
		.map((d: any) => d.name)

	it('parses every locale CSON file with valid non-empty messages and matching $N placeholders', () => {
		assert.ok(localeDirs.includes('en'))
		assert.ok(enKeys.length > 0)

		for (const locale of localeDirs) {
			const data = CSON.parseCSONFile(path.join(localesDir, locale, 'messages.cson')) as Record<string, { message: string }>
			for (const [key, entry] of Object.entries(data)) {
				assert.equal(typeof entry?.message, 'string', `${locale}.${key} must have a string message`)
				assert.ok(entry.message.length > 0, `${locale}.${key} must be non-empty`)
			}

			for (const key of enKeys) {
				if (!(key in data)) continue
				const enPlaceholders = (en[key].message.match(/\$[1-9]/g) || []).sort()
				const locPlaceholders = (data[key].message.match(/\$[1-9]/g) || []).sort()
				assert.deepEqual(
					locPlaceholders,
					enPlaceholders,
					`Placeholder mismatch in ${locale}.${key}`
				)
			}
		}
	})

	it('verifies full key parity for complete locales and documents partial-translation baseline', () => {
		const zhCN = CSON.parseCSONFile(path.join(localesDir, 'zh_CN/messages.cson')) as Record<string, unknown>
		assert.deepEqual(enKeys.filter(k => !(k in zhCN)), [])
		assert.deepEqual(Object.keys(zhCN).filter(k => !(k in en)), [])

		const ru = CSON.parseCSONFile(path.join(localesDir, 'ru/messages.cson')) as Record<string, unknown>
		assert.deepEqual(baselineKeys.filter(k => !(k in ru)), [])
		// ru retains legacy monitorPDFFiles key
		assert.deepEqual(Object.keys(ru).filter(k => !(k in en)), ['monitorPDFFiles'])

		// Partial translations documented at baseline so unexpected regressions still fail
		const expectedMissingMax: Record<string, number> = {
			pt_BR: 2,
			it: 41,
			fr: 118,
			zh_TW: 133,
		}
		for (const [locale, maxMissing] of Object.entries(expectedMissingMax)) {
			const data = CSON.parseCSONFile(path.join(localesDir, locale, 'messages.cson')) as Record<string, unknown>
			const missingCount = baselineKeys.filter(k => !(k in data)).length
			assert.ok(missingCount <= maxMissing, `${locale} missing key count regressed: ${missingCount} > ${maxMissing}`)
		}
	})
	it('keeps English defaults and adds recovery messages to both existing Chinese catalogs', () => {
		const manifest = CSON.parseCSONFile(path.join(REPO_ROOT, 'src/manifest.cson'))
		assert.equal(manifest.default_locale, 'en')
		for (const locale of ['zh_CN', 'zh_TW']) {
			const data = CSON.parseCSONFile(path.join(localesDir, locale, 'messages.cson')) as Record<string, { message: string }>
			for (const key of [...recoveryKeys, ...directStorageKeys]) {
				assert.ok(en[key].message)
				assert.ok(data[key].message)
				assert.notEqual(data[key].message, en[key].message)
			}
		}
	})

	it('provides English fallback and Chinese translations for all webpage submenu keys and addPaused (3.2)', () => {
		const zhCN = CSON.parseCSONFile(path.join(localesDir, 'zh_CN/messages.cson')) as Record<string, { message: string }>
		for (const key of [...webpageMenuKeys, ...filenameTemplateKeys, 'addPaused', 'addContextMenuToLink']) {
			assert.equal(typeof en[key]?.message, 'string')
			assert.ok(en[key].message.length > 0, `Missing en message for ${key}`)
			assert.equal(typeof zhCN[key]?.message, 'string')
			assert.ok(zhCN[key].message.length > 0, `Missing zh_CN message for ${key}`)
		}
	})

	it('provides English fallback and Chinese translations for all queue limit keys', () => {
		const zhCN = CSON.parseCSONFile(path.join(localesDir, 'zh_CN/messages.cson')) as Record<string, { message: string }>
		for (const key of queueLimitKeys) {
			assert.equal(typeof en[key]?.message, 'string')
			assert.ok(en[key].message.length > 0, `Missing en message for ${key}`)
			assert.equal(typeof zhCN[key]?.message, 'string')
			assert.ok(zhCN[key].message.length > 0, `Missing zh_CN message for ${key}`)
		}
	})

})
