import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { webextEnv } from '../helpers/webext-env.js'
import { handleWebpageMenuAction, buildOptionsDialogUrl } from '../../src/background/webpage-menu.js'
import { setupOptionClickDownload } from '../../src/background/option-click-download.js'

describe('Option+Shift+Click history override (content & background)', () => {
	let origSendMessage: any

	before(() => {
		origSendMessage = webextEnv.browser.runtime.sendMessage
	})

	after(() => {
		webextEnv.browser.runtime.sendMessage = origSendMessage
	})

	async function loadContentScript(settings: { plainClickDownload: boolean; optionClickDownload: boolean }) {
		const here = path.dirname(fileURLToPath(import.meta.url))
		// Works both from `.test-dist/tests/unit/` and `tests/unit/`
		const scriptPath = path.resolve(here, '../../src/content/option-click-download.js')
		const code = fs.readFileSync(scriptPath, 'utf-8')

		const sentMessages: any[] = []
		const docListeners = new Map<string, ((e: any) => any)[]>()
		const winListeners = new Map<string, ((e: any) => any)[]>()
		let feedbackEl: any

		class MockElement {
			tagName = 'A'
			baseURI = 'https://page.example/index.html'
			href = ''
			style: Record<string, string> = {}
			dataset: Record<string, string> = {}
			textContent = ''
			offsetWidth = 100
			offsetHeight = 30
			constructor(href = '') { this.href = href }
			matches(sel: string) { return sel.includes('a[href]') && Boolean(this.href) }
			getAttribute(name: string) { return name === 'href' ? this.href : null }
			setAttribute() { }
			remove() { feedbackEl = undefined }
		}

		const mockBrowser = {
			i18n: {
				getMessage: (key: string) => key,
			},
			storage: {
				onChanged: { addListener: () => { } },
				local: { get: async () => settings },
			},
			runtime: {
				sendMessage: async (msg: any) => {
					sentMessages.push(msg)
					return msg.action === 'options' ? 'options-dialog' : 'task-created-history-override'
				},
			},
		}

		const context = vm.createContext({
			URL,
			Element: MockElement,
			browser: mockBrowser,
			location: { href: 'https://page.example/index.html' },
			innerWidth: 1024,
			innerHeight: 768,
			setTimeout: () => 1,
			clearTimeout: () => { },
			window: {
				setTimeout: () => 1,
				addEventListener: (t: string, fn: any) => {
					const arr = winListeners.get(t) ?? []
					arr.push(fn)
					winListeners.set(t, arr)
				},
				removeEventListener: (t: string, fn: any) => {
					const arr = winListeners.get(t)
					if (!arr) return
					const i = arr.indexOf(fn)
					if (i !== -1) arr.splice(i, 1)
				},
			},
			document: {
				documentElement: {
					append: (el: any) => { feedbackEl = el },
				},
				createElement: () => new MockElement(),
				addEventListener: (t: string, fn: any) => {
					const arr = docListeners.get(t) ?? []
					arr.push(fn)
					docListeners.set(t, arr)
				},
				removeEventListener: (t: string, fn: any) => {
					const arr = docListeners.get(t)
					if (!arr) return
					const i = arr.indexOf(fn)
					if (i !== -1) arr.splice(i, 1)
				},
			},
		})

		vm.runInContext(code, context)
		await new Promise(r => setTimeout(r, 0))

		const dispatchClick = async (opts: {
			href: string
			altKey?: boolean
			shiftKey?: boolean
			ctrlKey?: boolean
			metaKey?: boolean
		}) => {
			let prevented = false
			const link = new MockElement(opts.href)
			const event = {
				isTrusted: true,
				defaultPrevented: false,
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
			for (const fn of [...(docListeners.get('click') ?? [])]) fn(event)
			for (const fn of [...(winListeners.get('click') ?? [])]) await fn(event)
			return { prevented, feedbackText: feedbackEl?.textContent }
		}

		return { sentMessages, dispatchClick }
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
})
