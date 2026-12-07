import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { webextEnv } from '../helpers/webext-env.js'
import { SimpleStorage } from '../../src/util/storage.js'
import { registerRemoteHandler } from '../../src/util/webext/remote.js'
import { backgroundRemote } from '../../src/common/common.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = fs.existsSync(path.resolve(__dirname, '../../src/_locales/en/messages.cson'))
	? path.resolve(__dirname, '../..')
	: path.resolve(__dirname, '../../..')

class MockEl {
	id = ''
	rel = ''
	href = ''
	value = ''
	disabled = false
	textContent = ''
	attributes = new Map<string, string>()
	children: MockEl[] = []
	parent: MockEl | null = null
	dataset: Record<string, string> = {}
	listeners = new Map<string, ((e: any) => void)[]>()

	constructor(public tagName: string) { }

	setAttribute(name: string, val: string) {
		this.attributes.set(name, val)
		if (name === 'id') this.id = val
		if (name === 'href') this.href = val
	}
	getAttribute(name: string) {
		if (name === 'href' && this.href) return this.href
		return this.attributes.get(name) ?? null
	}
	appendChild(child: MockEl) {
		return this.insertBefore(child, null)
	}
	insertBefore(child: MockEl, next: MockEl | null) {
		child.parent = this
		this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, child)
		return child
	}
	remove() {
		if (!this.parent) return
		const idx = this.parent.children.indexOf(this)
		if (idx !== -1) this.parent.children.splice(idx, 1)
		this.parent = null
	}
	addEventListener(type: string, fn: (e: any) => void) {
		const list = this.listeners.get(type) || []
		list.push(fn)
		this.listeners.set(type, list)
	}
	dispatch(type: string, event: any = {}) {
		for (const fn of [...(this.listeners.get(type) || [])]) fn(event)
	}
	click() {
		this.dispatch('click', {})
	}
}

describe('dialog bootstrap performance (Settings customCSS, theme-preload, openPopupWindow)', () => {
	let origDocument: any
	let origLocation: any
	let origWindowsUpdate: any
	let origWindowsCreate: any
	let origWindowsGetLastFocused: any

	let CUSTOM_CSS_CACHE_KEY!: typeof import('../../src/background/custom-css.js').CUSTOM_CSS_CACHE_KEY
	let getCustomCSS!: typeof import('../../src/background/custom-css.js').getCustomCSS
	let customCSSHandler: ReturnType<typeof registerRemoteHandler>
	let applyBaseAppearance!: typeof import('../../src/common/base.js').applyBaseAppearance
	let THEME_CACHE_KEY!: typeof import('../../src/common/base.js').THEME_CACHE_KEY
	let initCustomCSSPage!: typeof import('../../src/options/custom-css.js').initCustomCSSPage
	let openPopupWindow!: typeof import('../../src/background/open-window.js').openPopupWindow
	let isWebExtOOPDisabled!: boolean
	let localSettings!: typeof import('../../src/background/settings.js').localSettings

	before(async () => {
		const g = globalThis as any
		origDocument = g.document
		origLocation = g.location
		origWindowsUpdate = webextEnv.browser.windows.update
		origWindowsCreate = webextEnv.browser.windows.create
		origWindowsGetLastFocused = webextEnv.browser.windows.getLastFocused

		g.location = new URL('moz-extension://test-extension-id/background/background.html')
		const getCssMod = await import('../../src/background/custom-css.js')
		CUSTOM_CSS_CACHE_KEY = getCssMod.CUSTOM_CSS_CACHE_KEY
		getCustomCSS = getCssMod.getCustomCSS
		customCSSHandler = registerRemoteHandler({ getCustomCSS, setCustomCSS: getCssMod.setCustomCSS }, 'BackgroundRemote')
		const baseMod = await import('../../src/common/base.js')
		applyBaseAppearance = baseMod.applyBaseAppearance
		THEME_CACHE_KEY = baseMod.THEME_CACHE_KEY
		const customCssMod = await import('../../src/options/custom-css.js')
		initCustomCSSPage = customCssMod.initCustomCSSPage
		const settingsMod = await import('../../src/background/settings.js')
		localSettings = settingsMod.localSettings
		await localSettings.initialization
		const openWinMod = await import('../../src/background/open-window.js')
		openPopupWindow = openWinMod.openPopupWindow
		const oopMod = await import('../../src/background/webext-oop.js')
		isWebExtOOPDisabled = oopMod.isWebExtOOPDisabled
	})

	after(() => {
		customCSSHandler.destroy()
		const g = globalThis as any
		g.document = origDocument
		g.location = origLocation
		webextEnv.browser.windows.update = origWindowsUpdate
		webextEnv.browser.windows.create = origWindowsCreate
		webextEnv.browser.windows.getLastFocused = origWindowsGetLastFocused
	})

	afterEach(async () => {
		const g = globalThis as any
		g.document = origDocument
		webextEnv.browser.windows.update = origWindowsUpdate
		webextEnv.browser.windows.create = origWindowsCreate
		webextEnv.browser.windows.getLastFocused = origWindowsGetLastFocused
		webextEnv.resetIndexedDB()
		await webextEnv.clearStorage()
		localStorage.clear()
	})

	it('serializes startup migration, page reads, and a clear without restoring legacy CSS', async () => {
		const legacyCSS = 'body { border: 2px solid red; }'
		const etc = await SimpleStorage.create('etc')
		await etc.set('customCSS', legacyCSS)
		etc.close()

		const origOpen = indexedDB.open.bind(indexedDB)
		const origDatabases = indexedDB.databases.bind(indexedDB)
		let signalRead!: () => void
		const reading = new Promise<void>(resolve => { signalRead = resolve })
		let resumeRead!: () => void
		const delayed = new Promise<void>(resolve => { resumeRead = resolve })
		let openCount = 0
		indexedDB.databases = async () => {
			signalRead()
			await delayed
			return origDatabases()
		}
		indexedDB.open = (name, version) => {
			if (name === 'etc') openCount++
			return origOpen(name, version)
		}
		try {
			const startup = getCustomCSS()
			await reading
			const pageRead = backgroundRemote.getCustomCSS()
			const clear = backgroundRemote.setCustomCSS('')
			const laterPageRead = backgroundRemote.getCustomCSS()
			resumeRead()
			assert.deepEqual(await Promise.all([startup, pageRead, clear, laterPageRead]), [
				legacyCSS, legacyCSS, undefined, '',
			])
			assert.equal(webextEnv.getStorage().customCSSMigrated, true)
			assert.equal(webextEnv.getStorage().customCSS, '')
			assert.equal(localStorage.getItem(CUSTOM_CSS_CACHE_KEY), null)
			assert.equal(openCount, 1)
		} finally {
			resumeRead()
			indexedDB.open = origOpen
			indexedDB.databases = origDatabases
		}
	})

	it('updates Settings and paint cache when saving or clearing custom CSS in options', async () => {
		await webextEnv.setStorage({ customCSS: 'body { opacity: 0.9; }', customCSSMigrated: true })
		const head = new MockEl('HEAD')
		const textarea = new MockEl('TEXTAREA')
		textarea.id = 'customCSS'
		const save = new MockEl('BUTTON')
		save.id = 'save'
		const docListeners = new Map<string, ((e: any) => void)[]>()
		;(globalThis as any).document = {
			head,
			documentElement: { dataset: {} },
			getElementById: (id: string) => id === 'customCSS' ? textarea : id === 'save' ? save : null,
			querySelectorAll: () => [],
			addEventListener: (type: string, fn: (e: any) => void) => {
				const arr = docListeners.get(type) || []
				arr.push(fn)
				docListeners.set(type, arr)
			},
		}

		await initCustomCSSPage()
		assert.equal(textarea.value, 'body { opacity: 0.9; }')
		assert.equal(save.disabled, true)

		textarea.value = 'body { margin: 4px; }'
		textarea.dispatch('input')
		assert.equal(save.disabled, false)
		save.click()
		await new Promise(r => setTimeout(r, 5))
		assert.equal(webextEnv.getStorage().customCSS, 'body { margin: 4px; }')
		assert.equal(localStorage.getItem(CUSTOM_CSS_CACHE_KEY), 'body { margin: 4px; }')

		textarea.value = ''
		textarea.dispatch('input')
		save.click()
		await new Promise(r => setTimeout(r, 5))
		assert.equal(webextEnv.getStorage().customCSS, '')
		assert.equal(localStorage.getItem(CUSTOM_CSS_CACHE_KEY), null)
	})

	it('pre-applies cached theme and customCSS before body paint and reconciles updates cleanly', async () => {
		localStorage.setItem(CUSTOM_CSS_CACHE_KEY, 'body { color: cyan; }')

		const head = new MockEl('HEAD')
		const htmlEl = new MockEl('HTML')
		const doc = {
			head,
			documentElement: htmlEl,
			createElement: (tag: string) => new MockEl(tag.toUpperCase()),
			getElementById: (id: string) => head.children.find(c => c.id === id) ?? null,
			querySelector: (sel: string) => sel === 'meta[name="disable-custom-css"]'
				? head.children.find(c => c.tagName === 'META' && c.attributes.get('name') === 'disable-custom-css') ?? null
				: null,
		}
		;(globalThis as any).document = doc

		const preloadCode = fs.readFileSync(
			path.join(repoRoot, '.test-dist/src/common/theme-preload.js'),
			'utf-8'
		)
		;(0, eval)(preloadCode)

		assert.equal(doc.getElementById('theme-stylesheet'), null)
		assert.equal(doc.getElementById('custom-css-style')?.textContent, 'body { color: cyan; }')

		// Reconcile enabling dark mode after the preload inserted only the custom style.
		const origOpen = indexedDB.open.bind(indexedDB)
		let openCount = 0
		;(indexedDB as any).open = (...args: any[]) => {
			if (args[0] === 'etc') openCount++
			return (origOpen as any)(...args)
		}
		try {
			await applyBaseAppearance({
				theme: 'dark', customCSS: 'body { color: cyan; }', customCSSMigrated: true,
			}, false)
			assert.equal(htmlEl.dataset.theme, 'dark')
			assert.equal(doc.getElementById('theme-stylesheet')?.getAttribute('href'), '/common/theme/dark.css')
			assert.deepEqual(head.children.map(el => el.id), ['theme-stylesheet', 'custom-css-style'])

			await webextEnv.setStorage({ customCSS: '', customCSSMigrated: true })
			await applyBaseAppearance({ theme: '', customCSS: '', customCSSMigrated: true }, false)
			assert.equal(openCount, 0)
			assert.equal(htmlEl.dataset.theme, '')
			assert.equal(doc.getElementById('theme-stylesheet'), null)
			assert.equal(doc.getElementById('custom-css-style'), null)
			assert.equal(localStorage.getItem(THEME_CACHE_KEY), null)
			assert.equal(localStorage.getItem(CUSTOM_CSS_CACHE_KEY), null)
		} finally {
			;(indexedDB as any).open = origOpen
		}
	})

	it('skips cached customCSS in theme-preload when disable-custom-css meta is present', () => {
		localStorage.setItem(THEME_CACHE_KEY, 'dark')
		localStorage.setItem(CUSTOM_CSS_CACHE_KEY, 'body { color: cyan; }')

		const head = new MockEl('HEAD')
		const meta = new MockEl('META')
		meta.setAttribute('name', 'disable-custom-css')
		meta.setAttribute('content', '1')
		head.appendChild(meta)
		const htmlEl = new MockEl('HTML')
		const doc = {
			head,
			documentElement: htmlEl,
			createElement: (tag: string) => new MockEl(tag.toUpperCase()),
			getElementById: (id: string) => head.children.find(c => c.id === id) ?? null,
			querySelector: (sel: string) => sel === 'meta[name="disable-custom-css"]' ? meta : null,
		}
		;(globalThis as any).document = doc

		const preloadCode = fs.readFileSync(
			path.join(repoRoot, '.test-dist/src/common/theme-preload.js'),
			'utf-8'
		)
		;(0, eval)(preloadCode)

		assert.equal(htmlEl.dataset.theme, 'dark')
		assert.equal(doc.getElementById('custom-css-style'), null)
	})

	it('reads remembered windowExtents once and merges size/position fixes into one windows.update call', async () => {
		await localSettings.post({ windowSize: 'remember', windowPosition: 'remember' })
		const extentsKey = 'windowExtents./dialog/edit.html'
		const serialized = JSON.stringify({ width: 720, height: 360, left: 120, top: 80 })
		const origGetItem = localStorage.getItem.bind(localStorage)
		let getItemCalls = 0
		localStorage.setItem(extentsKey, serialized)
		;(localStorage as any).getItem = (k: string) => {
			if (k === extentsKey) getItemCalls++
			return origGetItem(k)
		}

		const updateCalls: any[] = []
		webextEnv.browser.windows.create = async (props: any) => ({
			id: 77,
			width: props.width - 10,
			height: props.height + 5,
			left: props.left + 20,
			top: props.top + 10,
			tabs: [{ id: 1 }],
			focused: true,
		}) as any
		;(webextEnv.browser.windows as any).update = async (id: number, info: any) => {
			updateCalls.push({ id, info })
			return {} as any
		}

		try {
			await openPopupWindow('moz-extension://test-extension-id/dialog/edit.html?id=1')
			assert.equal(getItemCalls, 1)
			assert.equal(updateCalls.length, 1)
			assert.deepEqual(updateCalls[0], {
				id: 77,
				info: { width: 720, height: isWebExtOOPDisabled ? 361 : 360, left: 120, top: 80 },
			})
		} finally {
			;(localStorage as any).getItem = origGetItem
		}
	})
})
