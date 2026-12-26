import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { webextEnv } from '../helpers/webext-env.js'
import { handleWebpageMenuAction, buildOptionsDialogUrl } from '../../src/background/webpage-menu.js'
import { setupOptionClickDownload, toOptionClickReply } from '../../src/background/option-click-download.js'

describe('Option+Shift+Click history override (content & background)', () => {
	let origSendMessage: any

	before(() => {
		origSendMessage = webextEnv.browser.runtime.sendMessage
	})

	after(() => {
		webextEnv.browser.runtime.sendMessage = origSendMessage
	})

	async function loadContentScript(
		settings: { plainClickDownload: boolean; optionClickDownload: boolean },
		options?: { sendMessage?: (msg: any) => Promise<any> },
	) {
		const here = path.dirname(fileURLToPath(import.meta.url))
		// Works both from `.test-dist/tests/unit/` and `tests/unit/`
		const guardScriptPath = path.resolve(here, '../../src/content/link-href-mutation-guard.js')
		const scriptPath = path.resolve(here, '../../src/content/option-click-download.js')
		const guardCode = fs.readFileSync(guardScriptPath, 'utf-8')
		const code = fs.readFileSync(scriptPath, 'utf-8')

		const sentMessages: any[] = []
		const warnings: string[] = []
		const docListeners = new Map<string, Array<{ fn: (e: any) => any; capture: boolean }>>()
		const winListeners = new Map<string, Array<{ fn: (e: any) => any; capture: boolean }>>()
		const storageListeners: Array<(changes: any, area: string) => void> = []
		let feedbackEl: any

		class MockElement {
			tagName = 'A'
			baseURI = 'https://page.example/index.html'
			isConnected = true
			style: Record<string, string> = {}
			dataset: Record<string, string> = {}
			textContent = ''
			offsetWidth = 100
			offsetHeight = 30
			private attrs = new Map<string, string>()
			constructor(href?: string) {
				if (href !== undefined) this.attrs.set('href', href)
			}
			get href() { return this.attrs.get('href') ?? '' }
			set href(value: string) { this.attrs.set('href', value) }
			matches(sel: string) {
				if (sel.includes('a[href]')) return this.attrs.has('href')
				return sel.includes('a')
			}
			hasAttribute(name: string) { return this.attrs.has(name) }
			getAttribute(name: string) { return this.attrs.get(name) ?? null }
			setAttribute(name: string, value: string) { this.attrs.set(name, String(value)) }
			removeAttribute(name: string) { this.attrs.delete(name) }
			remove() { feedbackEl = undefined }
		}

		const mockBrowser = {
			i18n: {
				getMessage: (key: string) => key,
			},
			storage: {
				onChanged: { addListener: (fn: any) => { storageListeners.push(fn) } },
				local: { get: async () => settings },
			},
			runtime: {
				sendMessage: async (msg: any) => {
					sentMessages.push(msg)
					if (options?.sendMessage) return options.sendMessage(msg)
					return { outcome: msg.action === 'options' ? 'options-dialog' : 'task-created-history-override' }
				},
			},
		}

		const addListener = (map: Map<string, Array<{ fn: (e: any) => any; capture: boolean }>>) =>
			(t: string, fn: any, capture = false) => {
				const arr = map.get(t) ?? []
				arr.push({ fn, capture: Boolean(capture) })
				map.set(t, arr)
			}
		const removeListener = (map: Map<string, Array<{ fn: (e: any) => any; capture: boolean }>>) =>
			(t: string, fn: any, capture = false) => {
				const arr = map.get(t)
				if (!arr) return
				const i = arr.findIndex(entry => entry.fn === fn && entry.capture === Boolean(capture))
				if (i !== -1) arr.splice(i, 1)
			}

		const context = vm.createContext({
			URL,
			Date,
			Element: MockElement,
			browser: mockBrowser,
			location: { href: 'https://page.example/index.html' },
			innerWidth: 1024,
			innerHeight: 768,
			console: { warn: (msg: string) => warnings.push(msg) },
			setTimeout: () => 1,
			clearTimeout: () => { },
			window: {
				location: { href: 'https://page.example/index.html' },
				setTimeout: () => 1,
				addEventListener: addListener(winListeners),
				removeEventListener: removeListener(winListeners),
			},
			document: {
				documentElement: {
					append: (el: any) => { feedbackEl = el },
				},
				createElement: () => new MockElement(),
				addEventListener: addListener(docListeners),
				removeEventListener: removeListener(docListeners),
			},
		})

		vm.runInContext(guardCode, context)
		vm.runInContext(code, context)
		await new Promise(r => setTimeout(r, 0))

		const dispatchDocEvent = (type: string, event: any, captureOnly?: boolean) => {
			for (const entry of [...(docListeners.get(type) ?? [])]) {
				if (captureOnly !== undefined && entry.capture !== captureOnly) continue
				entry.fn(event)
			}
		}

		const dispatchMouseDown = (link: MockElement) => {
			const event = {
				type: 'mousedown',
				isTrusted: true,
				defaultPrevented: false,
				cancelable: true,
				detail: 1,
				button: 0,
				composedPath: () => [link],
			}
			dispatchDocEvent('mousedown', event, true)
		}

		const dispatchClick = async (opts: {
			href?: string
			link?: MockElement
			altKey?: boolean
			shiftKey?: boolean
			ctrlKey?: boolean
			metaKey?: boolean
			defaultPrevented?: boolean
			mutateInPageClick?: (link: MockElement) => void
			waitForHandler?: boolean
		}) => {
			let prevented = Boolean(opts.defaultPrevented)
			const link = opts.link ?? new MockElement(opts.href)
			const event = {
				type: 'click',
				isTrusted: true,
				get defaultPrevented() { return prevented },
				cancelable: true,
				detail: 1,
				button: 0,
				ctrlKey: Boolean(opts.ctrlKey),
				metaKey: Boolean(opts.metaKey),
				altKey: Boolean(opts.altKey),
				shiftKey: Boolean(opts.shiftKey),
				clientX: 100,
				clientY: 100,
				composedPath: () => [link],
				preventDefault: () => { prevented = true },
			}
			// Capture listeners run before page click handlers
			dispatchDocEvent('click', event, true)
			opts.mutateInPageClick?.(link)
			dispatchDocEvent('click', event, false)
			const promises: Promise<any>[] = []
			for (const entry of [...(winListeners.get('click') ?? [])]) {
				const res = entry.fn(event)
				if (opts.waitForHandler !== false) await res
				else promises.push(Promise.resolve(res))
			}
			return { prevented, feedbackText: feedbackEl?.textContent, link, promises }
		}

		const updateStorage = (changes: Record<string, { newValue: boolean }>) => {
			for (const fn of storageListeners) fn(changes, 'local')
		}

		return {
			MockElement,
			sentMessages,
			warnings,
			docListeners,
			winListeners,
			dispatchMouseDown,
			dispatchClick,
			updateStorage,
		}
	}

	it('triggers direct download with ignoreHistory and override toast on Option+Shift+Click in plain-click mode', async () => {
		const { sentMessages, dispatchClick } = await loadContentScript({
			plainClickDownload: true,
			optionClickDownload: false,
		})

		// Plain Shift+Click is ignored
		const shiftOnly = await dispatchClick({ href: 'https://cdn.example/a.zip', shiftKey: true })
		assert.equal(shiftOnly.prevented, false)
		assert.equal(sentMessages.length, 0)

		// Option+Shift+Click triggers direct download with ignoreHistory: true
		const override = await dispatchClick({ href: 'https://cdn.example/a.zip', altKey: true, shiftKey: true })
		assert.equal(override.prevented, true)
		assert.deepEqual(JSON.parse(JSON.stringify(sentMessages)), [{
			type: 'option-click-download',
			action: 'download',
			url: 'https://cdn.example/a.zip',
			ignoreHistory: true,
		}])
		assert.equal(override.feedbackText, 'optionClickDownloadOverrideAdded')
	})

	it('renders every exact duplicate reason and the review hint on direct-click feedback', async () => {
		const { dispatchClick } = await loadContentScript(
			{ plainClickDownload: true, optionClickDownload: false },
			{
				sendMessage: async () => ({
					outcome: 'task-duplicate',
					reasons: ['Paused in the download list', 'Downloaded earlier'],
				}),
			},
		)
		const result = await dispatchClick({ href: 'https://cdn.example/dup.zip' })
		assert.equal(result.feedbackText, [
			'optionClickDownloadDuplicate',
			'Paused in the download list',
			'Downloaded earlier',
			'duplicateSkipReview',
		].join('\n'))
	})

	it('opens options dialog with ignoreHistory=1 on Option+Shift+Click in option-click-only mode', async () => {
		const { sentMessages, dispatchClick } = await loadContentScript({
			plainClickDownload: false,
			optionClickDownload: true,
		})

		const override = await dispatchClick({ href: 'https://cdn.example/b.zip', altKey: true, shiftKey: true })
		assert.equal(override.prevented, true)
		assert.deepEqual(JSON.parse(JSON.stringify(sentMessages)), [{
			type: 'option-click-download',
			action: 'options',
			url: 'https://cdn.example/b.zip',
			ignoreHistory: true,
		}])
		assert.equal(override.feedbackText, undefined)
	})

	it('takes a new snapshot after an ignored click on the same link', async () => {
		const { MockElement, sentMessages, dispatchMouseDown, dispatchClick } = await loadContentScript({
			plainClickDownload: false,
			optionClickDownload: true,
		})
		const link = new MockElement('/v1')
		dispatchMouseDown(link)
		assert.equal((await dispatchClick({ link })).prevented, false)
		link.setAttribute('href', '/v2')

		dispatchMouseDown(link)
		link.setAttribute('href', '/v2?click=1?click=1?click=1')
		assert.equal((await dispatchClick({ link, altKey: true })).prevented, true)
		assert.equal(link.getAttribute('href'), '/v2')
		assert.equal(sentMessages[0].url, new URL('/v2?click=1?click=1?click=1', link.baseURI).href)
	})

	it('forwards ignoreHistory through handleWebpageMenuAction and buildOptionsDialogUrl', async () => {
		const dialogUrl = new URL(buildOptionsDialogUrl(
			'moz-extension://id/dialog/edit.html',
			'https://cdn.example/file.zip',
			'https://page.example/',
			'Title',
			true,
		))
		assert.equal(dialogUrl.searchParams.get('ignoreHistory'), '1')

		const normalUrl = new URL(buildOptionsDialogUrl(
			'moz-extension://id/dialog/edit.html',
			'https://cdn.example/file.zip',
		))
		assert.equal(normalUrl.searchParams.get('ignoreHistory'), null)

		let receivedOptions: any
		const overrideOutcome = await handleWebpageMenuAction(
			'download',
			{ linkUrl: 'https://cdn.example/file.zip', ignoreHistory: true },
			{ id: 1, url: 'https://page.example/' },
			{
				openPanelIn: async () => { },
				openPopupWindow: async () => { },
				createTask: async (_data, options) => {
					receivedOptions = options
					return { outcome: 'created', taskId: 7, historyOverridden: true }
				},
				getURL: p => `moz-extension://id${p}`,
			},
		)
		assert.deepEqual(receivedOptions, { ignoreHistory: true })
		assert.equal(overrideOutcome.outcome, 'task-created-history-override')

		assert.equal(typeof setupOptionClickDownload, 'function')
	})

	it('restores click-mutated href on repeat plain-clicks, rapid double-click, mousedown mutations, and Option shortcuts', async () => {
		const pendingResolvers: Array<(v: unknown) => void> = []
		const resolveAll = (value: string) => {
			while (pendingResolvers.length) pendingResolvers.shift()!(
				value === 'task-duplicate'
					? { outcome: value, reasons: ['Already queued'] }
					: { outcome: value },
			)
		}
		const { MockElement, sentMessages, warnings, docListeners, dispatchMouseDown, dispatchClick, updateStorage } =
			await loadContentScript(
				{ plainClickDownload: true, optionClickDownload: true },
				{
					sendMessage: () => new Promise(resolve => {
						pendingResolvers.push(resolve)
					}),
				},
			)

		// Repeat plain-click and rapid double-click before first submission resolves
		const link = new MockElement('https://cdn.example/dl/1')
		const mutateClick = (el: InstanceType<typeof MockElement>) => {
			el.setAttribute('href', `${el.getAttribute('href')}?click=1`)
		}
		const first = await dispatchClick({ link, mutateInPageClick: mutateClick, waitForHandler: false })
		assert.equal(first.prevented, true)
		assert.equal(link.getAttribute('href'), 'https://cdn.example/dl/1')
		assert.equal(sentMessages[0].url, 'https://cdn.example/dl/1?click=1')

		const second = await dispatchClick({ link, mutateInPageClick: mutateClick, waitForHandler: false })
		assert.equal(second.prevented, true)
		assert.equal(link.getAttribute('href'), 'https://cdn.example/dl/1')
		assert.equal(sentMessages[1].url, 'https://cdn.example/dl/1?click=1')
		resolveAll('task-duplicate')
		await Promise.all([...first.promises, ...second.promises])

		// mousedown mutation is restored to pre-mousedown value on Option-click and Option+Shift+Click
		const submitLink = new MockElement('https://cdn.example/dl/2')
		dispatchMouseDown(submitLink)
		submitLink.setAttribute('href', 'https://cdn.example/dl/2?submit=1')
		const optClick = await dispatchClick({ link: submitLink, altKey: true, waitForHandler: false })
		assert.equal(optClick.prevented, true)
		assert.equal(submitLink.getAttribute('href'), 'https://cdn.example/dl/2')
		assert.equal(sentMessages[2].url, 'https://cdn.example/dl/2?submit=1')
		resolveAll('options-dialog')
		await Promise.all(optClick.promises)

		dispatchMouseDown(submitLink)
		submitLink.setAttribute('href', 'https://cdn.example/dl/2?submit=1')
		const overrideClick = await dispatchClick({ link: submitLink, altKey: true, shiftKey: true, waitForHandler: false })
		assert.equal(overrideClick.prevented, true)
		assert.equal(submitLink.getAttribute('href'), 'https://cdn.example/dl/2')
		assert.equal(sentMessages[3].url, 'https://cdn.example/dl/2?submit=1')
		assert.equal(sentMessages[3].ignoreHistory, true)
		resolveAll('task-created-history-override')
		await Promise.all(overrideClick.promises)

		// Page-cancelled click leaves mutated href untouched and logs no warning
		const warningCountBeforeCancel = warnings.length
		const cancelledLink = new MockElement('https://cdn.example/dl/3')
		await dispatchClick({
			link: cancelledLink,
			defaultPrevented: true,
			mutateInPageClick: el => el.setAttribute('href', 'https://cdn.example/dl/3?click=1'),
		})
		assert.equal(cancelledLink.getAttribute('href'), 'https://cdn.example/dl/3?click=1')
		assert.equal(warnings.length, warningCountBeforeCancel)

		// Disabling both shortcuts detaches guard listeners
		assert.ok((docListeners.get('pointerdown') ?? []).length > 0)
		updateStorage({
			plainClickDownload: { newValue: false },
			optionClickDownload: { newValue: false },
		})
		assert.equal((docListeners.get('pointerdown') ?? []).length, 0)
		assert.equal((docListeners.get('mousedown') ?? []).length, 0)
		assert.equal((docListeners.get('click') ?? []).length, 0)
	})
})

describe('toOptionClickReply', () => {
	it('keeps the exact reasons only for duplicate outcomes', () => {
		assert.deepEqual(toOptionClickReply({ outcome: 'task-duplicate', reasons: ['Paused in the download list'] }), {
			outcome: 'task-duplicate',
			reasons: ['Paused in the download list'],
		})
	})

	it('reports other outcomes by name alone', () => {
		for (const outcome of ['task-created', 'task-created-history-override', 'task-failed', 'options-dialog'] as const) {
			const reply = toOptionClickReply(outcome === 'task-failed'
				? { outcome, error: 'boom' }
				: { outcome, task: {} } as any)
			assert.deepEqual(reply, { outcome })
			assert.equal('reasons' in reply, false)
		}
	})
})
