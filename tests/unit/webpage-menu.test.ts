import { describe, it, before, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { webextEnv, recorded } from '../helpers/webext-env.js'
import { registerRemoteHandler } from '../../src/util/webext/remote.js'
import { Task } from '../../src/background/task.js'
import { localSettings } from '../../src/background/settings.js'
import { Settings, normalizeWebpageContextMenuType } from '../../src/common/settings.js'
import {
	WEBPAGE_MENU_IDS,
	WEBPAGE_MENU_CONTEXTS,
	WEBPAGE_MENU_DOCUMENT_PATTERNS,
	getTopLevelWebpageMenuAction,
	handleWebpageMenuAction,
	setupWebpageContextMenu,
	updateWebpageMenuForShown,
} from '../../src/background/webpage-menu.js'

describe('src/background/webpage-menu.ts & init.ts menu registration', () => {
	let initMod!: typeof import('../../src/background/init.js')
	let initialMenuCreateCalls: any[] = []

	before(async () => {
		await localSettings.initialization
		await Task.initialization
		webextEnv.resetRecorded()
		initMod = await import('../../src/background/init.js')
		// Flush microtasks for localSettings.listen initial callback
		await new Promise(r => setTimeout(r, 10))
		initialMenuCreateCalls = [...recorded.menusCreateCalls]
	})

	afterEach(async () => {
		await webextEnv.setStorage({
			addContextMenuToLink: true,
			addContextMenuToLinkType: 'downloadDirectly',
		})
		await new Promise(r => setTimeout(r, 10))
		webextEnv.resetRecorded()
	})

	it('registers top-level MDM: Download now by default, supports all 4 modes, switches cleanly, and toggles visibility (2.1)', async () => {
		const webpageCalls = initialMenuCreateCalls.filter(
			c => typeof c.id === 'string' && c.id.startsWith(WEBPAGE_MENU_IDS.parent)
		)
		assert.equal(webpageCalls.length, 1)

		const [topLevel] = webpageCalls
		assert.equal(topLevel.id, WEBPAGE_MENU_IDS.topLevel)
		assert.equal(topLevel.title, 'MDM: Download now')
		assert.equal(typeof topLevel.onclick, 'function')
		assert.deepEqual(topLevel.contexts, ['link', 'selection'])
		assert.deepEqual(topLevel.documentUrlPatterns, ['http://*/*', 'https://*/*'])

		// Old long extension-name label is absent
		assert.equal(
			webpageCalls.some(c => typeof c.title === 'string' && c.title.includes('Download with')),
			false
		)

		// Toggling visibility updates active top-level item in place without rebuilding duplicate entries
		webextEnv.resetRecorded()
		await webextEnv.setStorage({ addContextMenuToLink: false })
		await webextEnv.setStorage({ addContextMenuToLink: true })

		assert.equal(recorded.menusCreateCalls.length, 0)
		assert.deepEqual(recorded.menusUpdateCalls, [
			{ id: WEBPAGE_MENU_IDS.topLevel, updateProperties: { visible: false } },
			{ id: WEBPAGE_MENU_IDS.topLevel, updateProperties: { visible: true } },
		])

		// onShown disables top-level item for non-HTTP(S) links without selection and enables for valid links
		webextEnv.resetRecorded()
		await updateWebpageMenuForShown(
			{ menuIds: [WEBPAGE_MENU_IDS.topLevel], linkUrl: 'mailto:user@example.com' },
			webextEnv.browser.menus
		)
		assert.deepEqual(recorded.menusUpdateCalls, [
			{ id: WEBPAGE_MENU_IDS.topLevel, updateProperties: { enabled: false } },
		])
		assert.equal(recorded.menusRefreshCalls, 1)

		webextEnv.resetRecorded()
		await updateWebpageMenuForShown(
			{ menuIds: [WEBPAGE_MENU_IDS.topLevel], linkUrl: 'https://cdn.example/file.zip' },
			webextEnv.browser.menus
		)
		assert.deepEqual(recorded.menusUpdateCalls, [
			{ id: WEBPAGE_MENU_IDS.topLevel, updateProperties: { enabled: true } },
		])

		// Switching to addPaused replaces top-level item cleanly with MDM: Add paused
		webextEnv.resetRecorded()
		await webextEnv.setStorage({ addContextMenuToLinkType: 'addPaused' })
		await new Promise(r => setTimeout(r, 10))
		assert.deepEqual(recorded.menusRemoveCalls, [WEBPAGE_MENU_IDS.topLevel])
		assert.equal(recorded.menusCreateCalls.length, 1)
		assert.equal(recorded.menusCreateCalls[0].id, WEBPAGE_MENU_IDS.topLevel)
		assert.equal(recorded.menusCreateCalls[0].title, 'MDM: Add paused')

		// Switching to askForOptions replaces top-level item cleanly with MDM: Download options...
		webextEnv.resetRecorded()
		await webextEnv.setStorage({ addContextMenuToLinkType: 'askForOptions' })
		await new Promise(r => setTimeout(r, 10))
		assert.deepEqual(recorded.menusRemoveCalls, [WEBPAGE_MENU_IDS.topLevel])
		assert.equal(recorded.menusCreateCalls.length, 1)
		assert.equal(recorded.menusCreateCalls[0].id, WEBPAGE_MENU_IDS.topLevel)
		assert.equal(recorded.menusCreateCalls[0].title, 'MDM: Download options...')

		// Switching to submenu removes top-level item and creates the 6-item Download Manager submenu
		webextEnv.resetRecorded()
		await webextEnv.setStorage({ addContextMenuToLinkType: 'submenu' })
		await new Promise(r => setTimeout(r, 10))
		assert.deepEqual(recorded.menusRemoveCalls, [WEBPAGE_MENU_IDS.topLevel])
		assert.equal(recorded.menusCreateCalls.length, 6)

		const [parent, download, paused, options, separator, manager] = recorded.menusCreateCalls
		assert.equal(parent.id, WEBPAGE_MENU_IDS.parent)
		assert.equal(parent.title, 'Download Manager')
		assert.equal(parent.onclick, undefined)
		assert.equal(parent.visible, true)
		assert.deepEqual(parent.contexts, ['link', 'selection'])
		assert.deepEqual(parent.documentUrlPatterns, ['http://*/*', 'https://*/*'])

		assert.equal(download.id, WEBPAGE_MENU_IDS.download)
		assert.equal(download.parentId, WEBPAGE_MENU_IDS.parent)
		assert.equal(download.title, 'Download now')
		assert.equal(typeof download.onclick, 'function')

		assert.equal(paused.id, WEBPAGE_MENU_IDS.paused)
		assert.equal(paused.parentId, WEBPAGE_MENU_IDS.parent)
		assert.equal(paused.title, 'Add paused')
		assert.equal(typeof paused.onclick, 'function')

		assert.equal(options.id, WEBPAGE_MENU_IDS.options)
		assert.equal(options.parentId, WEBPAGE_MENU_IDS.parent)
		assert.equal(options.title, 'Download options...')
		assert.equal(typeof options.onclick, 'function')

		assert.equal(separator.id, WEBPAGE_MENU_IDS.separator)
		assert.equal(separator.parentId, WEBPAGE_MENU_IDS.parent)
		assert.equal(separator.type, 'separator')

		assert.equal(manager.id, WEBPAGE_MENU_IDS.manager)
		assert.equal(manager.parentId, WEBPAGE_MENU_IDS.parent)
		assert.equal(manager.title, 'Open manager')
		assert.equal(typeof manager.onclick, 'function')

		for (const child of [download, paused, options, separator, manager]) {
			assert.deepEqual(child.contexts, WEBPAGE_MENU_CONTEXTS)
			assert.deepEqual(child.documentUrlPatterns, WEBPAGE_MENU_DOCUMENT_PATTERNS)
		}

		// Visibility toggle in submenu mode updates parent in place without recreating
		webextEnv.resetRecorded()
		await webextEnv.setStorage({ addContextMenuToLink: false })
		await webextEnv.setStorage({ addContextMenuToLink: true })
		assert.equal(recorded.menusCreateCalls.length, 0)
		assert.deepEqual(recorded.menusUpdateCalls, [
			{ id: WEBPAGE_MENU_IDS.parent, updateProperties: { visible: false } },
			{ id: WEBPAGE_MENU_IDS.parent, updateProperties: { visible: true } },
		])

		// onShown disables download actions for non-HTTP(S) links without selection while keeping Open manager enabled
		webextEnv.resetRecorded()
		await updateWebpageMenuForShown(
			{ menuIds: [WEBPAGE_MENU_IDS.parent], linkUrl: 'mailto:user@example.com' },
			webextEnv.browser.menus
		)
		assert.deepEqual(recorded.menusUpdateCalls, [
			{ id: WEBPAGE_MENU_IDS.download, updateProperties: { enabled: false } },
			{ id: WEBPAGE_MENU_IDS.paused, updateProperties: { enabled: false } },
			{ id: WEBPAGE_MENU_IDS.options, updateProperties: { enabled: false } },
			{ id: WEBPAGE_MENU_IDS.manager, updateProperties: { enabled: true } },
		])
		assert.equal(recorded.menusRefreshCalls, 1)

		// Switching back to downloadDirectly removes submenu children then parent and restores single top-level item
		webextEnv.resetRecorded()
		await webextEnv.setStorage({ addContextMenuToLinkType: 'downloadDirectly' })
		await new Promise(r => setTimeout(r, 10))
		assert.deepEqual(recorded.menusRemoveCalls, [
			WEBPAGE_MENU_IDS.manager,
			WEBPAGE_MENU_IDS.separator,
			WEBPAGE_MENU_IDS.options,
			WEBPAGE_MENU_IDS.paused,
			WEBPAGE_MENU_IDS.download,
			WEBPAGE_MENU_IDS.parent,
		])
		assert.equal(recorded.menusCreateCalls.length, 1)
		assert.equal(recorded.menusCreateCalls[0].id, WEBPAGE_MENU_IDS.topLevel)

		// Unrelated panel menus do not trigger webpage onShown updates
		webextEnv.resetRecorded()
		await updateWebpageMenuForShown(
			{ menuIds: ['task-action-start'], linkUrl: 'mailto:user@example.com' },
			webextEnv.browser.menus
		)
		assert.equal(recorded.menusUpdateCalls.length, 0)
	})

	it('routes Download now, Add paused, and Download options explicitly regardless of legacy preference with owned async outcomes (2.2)', async () => {
		for (const legacyPref of ['downloadDirectly', 'askForOptions'] as const) {
			await webextEnv.setStorage({ addContextMenuToLinkType: legacyPref })

			const created: any[] = []
			const popups: string[] = []
			const panelCalls: string[] = []
			const deps = {
				openPanelIn: async (pos: 'tab' | 'window' | 'sidebar') => { panelCalls.push(pos) },
				openPopupWindow: async (url: string) => { popups.push(url) },
				createTask: async (data: any) => { created.push(data); return { outcome: 'created' as const, taskId: created.length } },
				getURL: (p: string) => `moz-extension://test-id${p}`,
			}

			// Download now
			const resDownload = await handleWebpageMenuAction(
				'download',
				{ linkUrl: 'https://cdn.example/file.zip' },
				{ id: 5, url: 'https://page.example/article', title: 'Article Page' },
				deps
			)
			assert.equal(resDownload.outcome, 'task-created')
			assert.equal(popups.length, 0)
			assert.equal(created.length, 1)
			assert.equal(created[0].url, 'https://cdn.example/file.zip')
			assert.equal(created[0].referrer, 'https://page.example/article')
			assert.equal(created[0].tabTitle, 'Article Page')
			assert.equal(created[0].state, 'downloading')

			// Add paused
			const resPaused = await handleWebpageMenuAction(
				'paused',
				{ linkUrl: 'http://cdn.example/paused.iso' },
				{ id: 5, url: 'https://page.example/article', title: 'Article Page' },
				deps
			)
			assert.equal(resPaused.outcome, 'task-created')
			assert.equal(popups.length, 0)
			assert.equal(created.length, 2)
			assert.equal(created[1].url, 'http://cdn.example/paused.iso')
			assert.equal(created[1].referrer, 'https://page.example/article')
			assert.equal(created[1].tabTitle, 'Article Page')
			assert.equal(created[1].state, 'paused')

			const resDuplicate = await handleWebpageMenuAction(
				'download',
				{ linkUrl: 'https://cdn.example/duplicate.zip' },
				{ id: 5, url: 'https://page.example/article' },
				{
					...deps,
					createTask: async () => ({ outcome: 'duplicate', reasons: [{ kind: 'in-flight' }] }),
				}
			)
			assert.equal(resDuplicate.outcome, 'task-duplicate')

			// Download options...
			const resOptions = await handleWebpageMenuAction(
				'options',
				{ linkUrl: 'https://cdn.example/opts.tar.gz' },
				{ id: 5, url: 'https://page.example/article' },
				deps
			)
			assert.equal(resOptions.outcome, 'options-dialog')
			assert.equal(created.length, 2)
			assert.equal(popups.length, 1)
			const parsed = new URL(popups[0])
			assert.equal(parsed.pathname, '/dialog/edit.html')
			assert.equal(parsed.searchParams.get('url'), 'https://cdn.example/opts.tar.gz')
			assert.equal(parsed.searchParams.get('referrer'), 'https://page.example/article')
		}

		// Unsupported protocols without selection create no task and open no dialog
		for (const badUrl of ['mailto:a@example.com', 'javascript:void(0)', 'ftp://example.com/a', 'file:///tmp/a', undefined]) {
			for (const action of ['download', 'paused', 'options'] as const) {
				let touched = false
				const res = await handleWebpageMenuAction(
					action,
					{ linkUrl: badUrl },
					{ id: 5, url: 'https://page.example/' },
					{
						openPanelIn: async () => { touched = true },
						openPopupWindow: async () => { touched = true },
						createTask: async () => { touched = true; throw new Error('unexpected create') },
						getURL: (p: string) => `moz-extension://test-id${p}`,
					}
				)
				assert.equal(res.outcome, 'ignored-unsupported-link')
				assert.equal(touched, false)
			}
		}

		// Async ownership: handleWebpageMenuAction does not resolve until createTask settles, and onclick catches rejections
		let resolveTask!: () => void
		let settled = false
		const pending = handleWebpageMenuAction(
			'download',
			{ linkUrl: 'https://cdn.example/async.bin' },
			{ id: 1, url: 'https://page.example/' },
			{
				openPanelIn: async () => { },
				openPopupWindow: async () => { },
				createTask: () => new Promise(r => { resolveTask = () => r({ outcome: 'created' as const, taskId: 9 }) }),
				getURL: (p: string) => `moz-extension://test-id${p}`,
			}
		).then(res => { settled = true; return res })

		await new Promise(r => setTimeout(r, 10))
		assert.equal(settled, false)
		resolveTask()
		const resolved = await pending
		assert.equal(settled, true)
		assert.equal(resolved.outcome, 'task-created')

		// Rejected createTask propagates from handleWebpageMenuAction, while menu onclick catches it
		const createdMenus: any[] = []
		const origError = console.error
		const loggedErrors: any[] = []
		console.error = (...args: any[]) => { loggedErrors.push(args) }
		try {
			setupWebpageContextMenu({
				openPanelIn: async () => { },
				openPopupWindow: async () => { },
				createTask: async () => { throw new Error('boom-create') },
				getURL: (p: string) => `moz-extension://test-id${p}`,
				listenVisibility: () => { },
				initialMenuType: 'submenu',
				menus: {
					create: (props: any) => { createdMenus.push(props); return props.id },
					update: async () => { },
				},
			})
			const downloadItem = createdMenus.find(m => m.id === WEBPAGE_MENU_IDS.download)
			downloadItem.onclick({ linkUrl: 'https://cdn.example/fail.bin' }, { id: 1, url: 'https://page.example/' })
			await new Promise(r => setTimeout(r, 10))
			assert.equal(loggedErrors.length, 1)
		} finally {
			console.error = origError
		}
	})

	it('routes top-level clicks for downloadDirectly, addPaused, and askForOptions across links and selections (2.2)', async () => {
		const created: any[] = []
		const popups: string[] = []
		let typeListener: ((v?: string) => void) | undefined
		const createdMenus: any[] = []

		const handle = setupWebpageContextMenu({
			openPanelIn: async () => { },
			openPopupWindow: async url => { popups.push(url) },
			createTask: async data => { created.push(data); return { outcome: 'created' as const, taskId: created.length } },
			getURL: p => `moz-extension://test-id${p}`,
			listenVisibility: fn => fn(true),
			listenMenuType: fn => { typeListener = fn },
			menus: {
				create: (props: any) => { createdMenus.push(props); return props.id },
				update: async () => { },
				remove: async () => { },
			},
		})

		assert.equal(getTopLevelWebpageMenuAction('downloadDirectly'), 'download')
		assert.equal(getTopLevelWebpageMenuAction('addPaused'), 'paused')
		assert.equal(getTopLevelWebpageMenuAction('askForOptions'), 'options')

		// 1) downloadDirectly on link -> immediate task creation
		await createdMenus[createdMenus.length - 1].onclick(
			{ linkUrl: 'https://cdn.example/top-direct.bin' },
			{ id: 7, url: 'https://page.example/top' }
		)
		await new Promise(r => setTimeout(r, 10))
		assert.equal(created.length, 1)
		assert.equal(created[0].url, 'https://cdn.example/top-direct.bin')
		assert.equal(created[0].state, 'downloading')

		// 2) addPaused on link and selection -> paused task and paused selection picker
		typeListener?.('addPaused')
		await handle.whenIdle()
		await createdMenus[createdMenus.length - 1].onclick(
			{ linkUrl: 'https://cdn.example/top-paused.bin' },
			{ id: 8, url: 'https://page.example/paused' }
		)
		await createdMenus[createdMenus.length - 1].onclick(
			{ selectionText: 'selected links' },
			{ id: 9, url: 'https://page.example/selection' }
		)
		await new Promise(r => setTimeout(r, 10))
		assert.equal(created.length, 2)
		assert.equal(created[1].url, 'https://cdn.example/top-paused.bin')
		assert.equal(created[1].state, 'paused')
		assert.equal(popups.length, 1)
		const pausedSelectionUrl = new URL(popups[0])
		assert.equal(pausedSelectionUrl.pathname, '/dialog/create.html')
		assert.equal(pausedSelectionUrl.searchParams.get('mode'), 'paused')
		assert.equal(pausedSelectionUrl.searchParams.get('sourceTabId'), '9')

		// 3) askForOptions on link -> edit dialog
		typeListener?.('askForOptions')
		await handle.whenIdle()
		await createdMenus[createdMenus.length - 1].onclick(
			{ linkUrl: 'https://cdn.example/top-options.bin' },
			{ id: 10, url: 'https://page.example/opts' }
		)
		await new Promise(r => setTimeout(r, 10))
		assert.equal(popups.length, 2)
		const optsUrl = new URL(popups[1])
		assert.equal(optsUrl.pathname, '/dialog/edit.html')
		assert.equal(optsUrl.searchParams.get('url'), 'https://cdn.example/top-options.bin')
	})

	it('routes selection invocations with explicit mode and sourceTabId, preserving selection precedence and ignoring raw selected text URLs (2.3)', async () => {
		const popups: string[] = []
		let createdTasks = 0
		const deps = {
			openPanelIn: async () => { },
			openPopupWindow: async (url: string) => { popups.push(url) },
			createTask: async () => { createdTasks++; return { outcome: 'created' as const, taskId: createdTasks } },
			getURL: (p: string) => `moz-extension://test-id${p}`,
		}

		// Selection + clicked link (even valid link) opens picker rather than creating a direct task
		await handleWebpageMenuAction(
			'paused',
			{
				linkUrl: 'https://cdn.example/direct.zip',
				selectionText: 'https://arbitrary.example/one.zip\nhttps://arbitrary.example/two.zip',
			},
			{ id: 33, url: 'https://page.example/gallery' },
			deps
		)
		await handleWebpageMenuAction(
			'download',
			{
				linkUrl: 'mailto:ignored@example.com',
				selectionText: 'Select these links',
			},
			{ id: 34, url: 'https://page.example/list' },
			deps
		)
		await handleWebpageMenuAction(
			'options',
			{ selectionText: 'More links' },
			{ id: 35, url: 'https://page.example/other' },
			deps
		)

		assert.equal(createdTasks, 0)
		assert.equal(popups.length, 3)

		const u0 = new URL(popups[0])
		assert.equal(u0.pathname, '/dialog/create.html')
		assert.equal(u0.searchParams.get('selectedLinks'), '1')
		assert.equal(u0.searchParams.get('mode'), 'paused')
		assert.equal(u0.searchParams.get('sourceTabId'), '33')
		assert.equal(popups[0].includes('arbitrary.example'), false)

		const u1 = new URL(popups[1])
		assert.equal(u1.pathname, '/dialog/create.html')
		assert.equal(u1.searchParams.get('selectedLinks'), '1')
		assert.equal(u1.searchParams.get('mode'), 'download')
		assert.equal(u1.searchParams.get('sourceTabId'), '34')

		const u2 = new URL(popups[2])
		assert.equal(u2.pathname, '/dialog/create.html')
		assert.equal(u2.searchParams.get('selectedLinks'), '1')
		assert.equal(u2.searchParams.get('mode'), 'download')
		assert.equal(u2.searchParams.get('sourceTabId'), '35')
	})

	it('wires Open manager to existing tab activation or tab creation without creating tasks (2.4)', async () => {
		let createdTasks = 0
		const deps = {
			openPanelIn: initMod.openPanelIn,
			openPopupWindow: async () => { throw new Error('unexpected popup') },
			createTask: async () => { createdTasks++; return { outcome: 'created' as const, taskId: createdTasks } },
			getURL: (p: string) => `moz-extension://test-id${p}`,
		}

		// 1) Manager tab already open -> activateTab() returns true, no tabs.create
		const reg = registerRemoteHandler({ activateTab: () => true }, 'TaskSyncRemote')
		try {
			const res = await handleWebpageMenuAction(
				'manager',
				{ linkUrl: 'mailto:ignored@example.com', selectionText: 'ignored selection' },
				{ id: 12, url: 'https://page.example/' },
				deps
			)
			assert.equal(res.outcome, 'manager')
			assert.equal(recorded.tabsCreateCalls.length, 0)
			assert.equal(createdTasks, 0)
		} finally {
			reg.destroy()
		}

		// 2) Manager closed -> activateTab() returns undefined, opens manager tab
		webextEnv.resetRecorded()
		const resClosed = await handleWebpageMenuAction(
			'manager',
			{ linkUrl: 'https://cdn.example/file.zip' },
			{ id: 12, url: 'https://page.example/' },
			deps
		)
		assert.equal(resClosed.outcome, 'manager')
		assert.equal(recorded.tabsCreateCalls.length, 1)
		assert.match(recorded.tabsCreateCalls[0].url, /\/panel\/panel\.html$/)
		assert.equal(createdTasks, 0)
	})

	it('exposes 4-mode addContextMenuToLinkType selector in Options and defaults to downloadDirectly (3.1)', () => {
		const here = path.dirname(fileURLToPath(import.meta.url))
		const repoRoot = fs.existsSync(path.resolve(here, '../../src/options/options.pug'))
			? path.resolve(here, '../..')
			: path.resolve(here, '../../..')
		const optionsPug = fs.readFileSync(path.join(repoRoot, 'src/options/options.pug'), 'utf-8')

		assert.ok(optionsPug.includes("data-key='addContextMenuToLink'"))
		assert.ok(optionsPug.includes("data-key='addContextMenuToLinkType'"))
		assert.ok(optionsPug.includes("value='downloadDirectly'"))
		assert.ok(optionsPug.includes("value='addPaused'"))
		assert.ok(optionsPug.includes("value='askForOptions'"))
		assert.ok(optionsPug.includes("value='submenu'"))
		assert.ok(optionsPug.includes("data-i18n='addContextMenuToLinkDesc'"))
		assert.ok(optionsPug.includes("data-key='showAddPaused'"))
		assert.ok(optionsPug.includes("data-key='monitorDownloadType'"))

		const defaults = new Settings()
		assert.equal(defaults.addContextMenuToLinkType, 'downloadDirectly')
		assert.equal(defaults.addContextMenuToLink, true)
		assert.equal(defaults.showAddPaused, false)
		assert.equal(normalizeWebpageContextMenuType('downloadDirectly'), 'downloadDirectly')
		assert.equal(normalizeWebpageContextMenuType('addPaused'), 'addPaused')
		assert.equal(normalizeWebpageContextMenuType('askForOptions'), 'askForOptions')
		assert.equal(normalizeWebpageContextMenuType('submenu'), 'submenu')
		assert.equal(normalizeWebpageContextMenuType('invalid-mode'), 'downloadDirectly')
	})

	it('forwards tab.title into options dialog query params', async () => {
		const popups: string[] = []
		const res = await handleWebpageMenuAction(
			'options',
			{ linkUrl: 'https://cdn.example/file.zip' },
			{ id: 8, url: 'https://page.example/docs', title: 'Project Files' },
			{
				openPanelIn: async () => { },
				openPopupWindow: async url => { popups.push(url) },
				createTask: async () => { throw new Error('unexpected create') },
				getURL: p => `moz-extension://test-id${p}`,
			}
		)
		assert.equal(res.outcome, 'options-dialog')
		assert.equal(popups.length, 1)
		const parsed = new URL(popups[0])
		assert.equal(parsed.pathname, '/dialog/edit.html')
		assert.equal(parsed.searchParams.get('tabTitle'), 'Project Files')
	})
})

describe('webpage menu rebuild flag', () => {
	function setupRebuildMenu(options: { withRemove: boolean }) {
		let visibilityListener: ((value?: boolean) => void) | undefined
		let menuTypeListener: ((value?: string) => void) | undefined
		const updates: unknown[][] = []
		const menus: Record<string, unknown> = {
			create: (props: { id: string }) => props.id,
			update: async (...args: unknown[]) => { updates.push(args) },
		}
		if (options.withRemove) {
			menus.remove = () => new Promise(resolve => setTimeout(resolve, 5))
		}
		const menu = setupWebpageContextMenu({
			openPanelIn: async () => { },
			openPopupWindow: async () => { },
			createTask: async () => ({ outcome: 'failed', error: 'unused' }),
			getURL: (path: string) => path,
			listenVisibility: (fn: (value?: boolean) => void) => { visibilityListener = fn },
			listenMenuType: (fn: (value?: string) => void) => { menuTypeListener = fn },
			initialMenuType: 'submenu',
			menus,
		} as any)
		return {
			menu,
			updates,
			setVisible: (value: boolean) => visibilityListener!(value),
			setMenuType: (value: string) => menuTypeListener!(value),
		}
	}

	it('applies a visibility change made right after a rebuild that never awaits menus.remove', () => {
		const { updates, setVisible, setMenuType } = setupRebuildMenu({ withRemove: false })

		setMenuType('downloadDirectly')
		setVisible(true)

		assert.equal(updates.length, 1)
	})

	it('accepts a second mode change made right after a rebuild that never awaits menus.remove', async () => {
		const { menu, setMenuType } = setupRebuildMenu({ withRemove: false })

		setMenuType('downloadDirectly')
		setMenuType('submenu')
		await menu.whenIdle()

		assert.notEqual(menu.parentId, undefined)
	})

	it('applies a mode change made while a rebuild that awaits menus.remove is pending', async () => {
		const { menu, setMenuType } = setupRebuildMenu({ withRemove: true })

		setMenuType('downloadDirectly')
		setMenuType('submenu')
		await menu.whenIdle()

		assert.notEqual(menu.parentId, undefined)
	})

	it('applies visibility after a rebuild that awaits menus.remove has settled', async () => {
		const { menu, updates, setVisible, setMenuType } = setupRebuildMenu({ withRemove: true })

		setMenuType('downloadDirectly')
		await menu.whenIdle()
		setVisible(true)

		assert.equal(updates.length, 1)
	})
})
