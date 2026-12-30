import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv, recorded } from '../helpers/webext-env.js'
import { TaskData } from '../../src/common/task-data.js'
import { Settings } from '../../src/common/settings.js'
import type { EditDialogInitData } from '../../src/background/background.js'

class FakeClassList {
	private set = new Set<string>()
	constructor(private el: FakeEl) { }
	add(...tokens: string[]) { for (const t of tokens) this.set.add(t); this.sync() }
	remove(...tokens: string[]) { for (const t of tokens) this.set.delete(t); this.sync() }
	toggle(token: string, force?: boolean) {
		const next = force === undefined ? !this.set.has(token) : Boolean(force)
		if (next) this.set.add(token); else this.set.delete(token)
		this.sync(); return next
	}
	contains(token: string) { return this.set.has(token) }
	private sync() {
		if (this.set.size) this.el.attributesMap.set('class', [...this.set].join(' '))
		else this.el.attributesMap.delete('class')
	}
}

class FakeEvent {
	defaultPrevented = false
	propagationStopped = false
	target: any = null
	key: string
	bubbles: boolean
	isComposing: boolean
	ctrlKey: boolean
	metaKey: boolean
	altKey: boolean
	shiftKey: boolean
	constructor(public type: string, init: any = {}) {
		this.bubbles = Boolean(init.bubbles)
		this.key = init.key ?? ''
		this.isComposing = Boolean(init.isComposing)
		this.ctrlKey = Boolean(init.ctrlKey)
		this.metaKey = Boolean(init.metaKey)
		this.altKey = Boolean(init.altKey)
		this.shiftKey = Boolean(init.shiftKey)
	}
	preventDefault() { this.defaultPrevented = true }
	stopPropagation() { this.propagationStopped = true }
}

let activeDoc: any
const docListeners = new Map<string, ((e: any) => void)[]>()

class FakeEl {
	tagName = 'DIV'
	id = ''
	parentElement: FakeEl | null = null
	parentNode: FakeEl | null = null
	children: FakeEl[] = []
	attributesMap = new Map<string, string>()
	classList = new FakeClassList(this)
	dataset: Record<string, string> = {}
	hidden = false
	disabled = false
	readOnly = false
	type = ''
	value = ''
	textContent = ''
	private listeners = new Map<string, ((e: any) => void)[]>()

	get firstElementChild(): FakeEl | null { return this.children[0] ?? null }
	get previousElementSibling(): FakeEl | null {
		if (!this.parentElement) return null
		const idx = this.parentElement.children.indexOf(this)
		return idx > 0 ? this.parentElement.children[idx - 1] : null
	}
	hasAttribute(name: string) { return this.attributesMap.has(name) }
	getAttribute(name: string) { return this.attributesMap.get(name) ?? null }
	setAttribute(name: string, val: string) {
		this.attributesMap.set(name, String(val))
		if (name === 'id') this.id = String(val)
		if (name.startsWith('data-')) {
			const k = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
			this.dataset[k] = String(val)
		}
	}
	removeAttribute(name: string) {
		this.attributesMap.delete(name)
		if (name === 'hidden') this.hidden = false
	}
	appendChild<T extends FakeEl>(child: T): T {
		child.parentElement = this
		child.parentNode = this
		this.children.push(child)
		return child
	}
	insertBefore<T extends FakeEl>(node: T, ref: FakeEl | null): T {
		if (!ref) return this.appendChild(node)
		const idx = this.children.indexOf(ref)
		if (idx === -1) return this.appendChild(node)
		node.parentElement = this
		node.parentNode = this
		this.children.splice(idx, 0, node)
		return node
	}
	addEventListener(type: string, fn: (e: any) => void) {
		const arr = this.listeners.get(type) || []
		arr.push(fn)
		this.listeners.set(type, arr)
	}
	dispatchEvent(event: any) {
		if (!event.target) event.target = this
		let cur: FakeEl | null = this
		let reachedRoot = false
		while (cur) {
			for (const fn of [...(cur.listeners.get(event.type) || [])]) fn(event)
			if (cur === activeDoc.body) reachedRoot = true
			if (!event.bubbles || event.propagationStopped) break
			cur = cur.parentElement
		}
		if (reachedRoot && event.bubbles && !event.propagationStopped) {
			for (const fn of [...(docListeners.get(event.type) || [])]) fn(event)
		}
		return !event.defaultPrevented
	}
	focus() { activeDoc.activeElement = this }
	blur() { if (activeDoc.activeElement === this) activeDoc.activeElement = activeDoc.body }
	contains(node: FakeEl | null): boolean {
		let cur: FakeEl | null = node
		while (cur) {
			if (cur === this) return true
			cur = cur.parentElement
		}
		return false
	}
	checkValidity() { return true }
	click() {
		this.dispatchEvent(new FakeEvent('click', { bubbles: true }))
		if (this.type === 'submit' || this.classList.contains('submit')) {
			this.closest('form')?.dispatchEvent(new FakeEvent('submit', { bubbles: true }))
		}
	}
	matchesSingle(sel: string): boolean {
		const s = sel.trim()
		if (s.startsWith('#')) return this.id === s.slice(1)
		if (s.startsWith('.')) return this.classList.contains(s.slice(1))
		const attr = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(s)
		if (attr) {
			if (!this.hasAttribute(attr[1])) return false
			return attr[2] === undefined ? true : this.getAttribute(attr[1]) === attr[2]
		}
		return this.tagName.toLowerCase() === s.toLowerCase()
	}
	matchesSelector(selector: string): boolean {
		const parts = selector.trim().split(/\s+/)
		if (parts.length === 1) return this.matchesSingle(parts[0])
		if (!this.matchesSingle(parts[parts.length - 1])) return false
		let idx = parts.length - 2
		let cur = this.parentElement
		while (idx >= 0) {
			while (cur && !cur.matchesSingle(parts[idx])) cur = cur.parentElement
			if (!cur) return false
			cur = cur.parentElement
			idx--
		}
		return true
	}
	querySelectorAll(selector: string): FakeEl[] {
		const out: FakeEl[] = []
		const walk = (n: FakeEl) => {
			for (const c of n.children) {
				if (c.matchesSelector(selector)) out.push(c)
				walk(c)
			}
		}
		walk(this)
		return out
	}
	querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null }
	closest(selector: string): FakeEl | null {
		const parts = selector.split(',').map(s => s.trim()).filter(Boolean)
		let cur: FakeEl | null = this
		while (cur) {
			if (parts.some(p => cur!.matchesSelector(p))) return cur
			cur = cur.parentElement
		}
		return null
	}
}

class FakeFormEl extends FakeEl { tagName = 'FORM' }

const ceRegistry = new Map<string, any>()
function makeEl(tag: string, isAttr?: string): FakeEl {
	if (isAttr && ceRegistry.has(isAttr)) {
		const el = new (ceRegistry.get(isAttr))()
		el.tagName = tag.toUpperCase()
		return el
	}
	const el = tag.toLowerCase() === 'form' ? new FakeFormEl() : new FakeEl()
	el.tagName = tag.toUpperCase()
	return el
}

function buildPanelEditModalDom() {
	const body = makeEl('body')
	const modal = makeEl('div')
	modal.id = 'edit-task-modal'
	modal.classList.add('modal-container')
	modal.hidden = true

	const dialog = makeEl('div')
	dialog.classList.add('modal-dialog')
	const closeBtn = makeEl('button')
	closeBtn.id = 'edit-task-modal-close'
	closeBtn.classList.add('modal-close')
	dialog.appendChild(closeBtn)

	const form = makeEl('form', 'task-form')
	form.classList.add('task-form')

	const addInput = (key: string) => {
		const label = makeEl('label')
		const input = makeEl('input')
		input.setAttribute('data-key', key)
		label.appendChild(input)
		form.appendChild(label)
		return input
	}
	addInput('url')
	addInput('referrer')
	addInput('filenameTemplate')
	addInput('checksum')

	const sugLabel = makeEl('label')
	sugLabel.classList.add('filename-suggestions-label')
	sugLabel.hidden = true
	const sugSelect = makeEl('select')
	sugSelect.classList.add('filename-suggestion-select')
	sugLabel.appendChild(sugSelect)
	form.appendChild(sugLabel)

	const tools = makeEl('div')
	tools.classList.add('filename-template-tools')
	const presetSelect = makeEl('select')
	presetSelect.classList.add('filename-preset-select')
	const placeholderSelect = makeEl('select')
	placeholderSelect.classList.add('filename-placeholder-select')
	tools.appendChild(presetSelect)
	tools.appendChild(placeholderSelect)
	form.appendChild(tools)

	const net = makeEl('details')
	net.classList.add('network-options')
	for (const k of ['maxThreads', 'minChunkSize', 'maxRetries']) {
		const inp = makeEl('input')
		inp.setAttribute('data-key', k)
		net.appendChild(inp)
	}
	form.appendChild(net)

	for (const cls of ['save-recovery', 'file-size-label', 'destination-label', 'original-filename-label', 'submission-failures']) {
		const el = makeEl('div')
		el.classList.add(cls)
		el.hidden = true
		if (cls === 'file-size-label') {
			const span = makeEl('span')
			span.classList.add('file-size-span')
			const val = makeEl('span')
			val.classList.add('file-size-value')
			span.appendChild(val)
			el.appendChild(span)
		} else if (cls === 'destination-label') {
			const val = makeEl('span')
			val.classList.add('destination-value')
			el.appendChild(val)
		} else if (cls === 'original-filename-label') {
			const val = makeEl('span')
			val.classList.add('original-filename')
			el.appendChild(val)
		} else if (cls === 'submission-failures') {
			const ul = makeEl('ul')
			ul.classList.add('submission-errors')
			const retry = makeEl('button')
			retry.classList.add('retry-failed')
			el.appendChild(ul)
			const dups = makeEl('ul')
			dups.classList.add('submission-duplicates')
			el.appendChild(dups)
			el.appendChild(retry)
		}
		form.appendChild(el)
	}

	for (const cls of ['copy-address', 'cancel', 'add-paused', 'submit']) {
		const btn = makeEl('button')
		btn.classList.add(cls)
		btn.type = cls === 'submit' ? 'submit' : 'button'
		form.appendChild(btn)
	}

	dialog.appendChild(form)
	modal.appendChild(dialog)
	body.appendChild(modal)
	return { body, modal, form, closeBtn }
}

describe('src/panel/edit-modal.ts in-panel Edit modal', () => {
	let origDocument: any
	let origHTMLElement: any
	let origHTMLFormElement: any
	let origCustomElements: any
	let origLocation: any
	let origSendMessage: any
	let createPanelEditModal!: typeof import('../../src/panel/edit-modal.js').createPanelEditModal

	before(async () => {
		const g = globalThis as any
		origDocument = g.document
		origHTMLElement = g.HTMLElement
		origHTMLFormElement = g.HTMLFormElement
		origCustomElements = g.customElements
		origLocation = g.location
		origSendMessage = webextEnv.browser.runtime.sendMessage

		g.HTMLElement = FakeEl
		g.HTMLFormElement = FakeFormEl
		g.customElements = {
			define(name: string, ctor: any) { ceRegistry.set(name, ctor) },
		}
		g.location = new URL('moz-extension://id/panel/panel.html')
		activeDoc = {
			body: makeEl('body'),
			activeElement: null,
			querySelector: (s: string) => activeDoc.body.querySelector(s),
			querySelectorAll: (s: string) => activeDoc.body.querySelectorAll(s),
			getElementById: (id: string) => activeDoc.body.querySelector(`#${id}`),
			createElement: (tag: string) => makeEl(tag),
			addEventListener: (t: string, fn: any) => {
				const arr = docListeners.get(t) || []
				arr.push(fn)
				docListeners.set(t, arr)
			},
			removeEventListener: (t: string, fn: any) => {
				const arr = docListeners.get(t)
				if (!arr) return
				const i = arr.indexOf(fn)
				if (i !== -1) arr.splice(i, 1)
			},
			dispatchEvent: (e: any) => {
				if (!e.target) e.target = activeDoc.body
				for (const fn of [...(docListeners.get(e.type) || [])]) fn(e)
				return !e.defaultPrevented
			},
		}
		g.document = activeDoc

		const mod = await import('../../src/panel/edit-modal.js')
		createPanelEditModal = mod.createPanelEditModal
	})

	after(() => {
		const g = globalThis as any
		g.document = origDocument
		g.HTMLElement = origHTMLElement
		g.HTMLFormElement = origHTMLFormElement
		g.customElements = origCustomElements
		g.location = origLocation
		webextEnv.browser.runtime.sendMessage = origSendMessage
	})

	afterEach(() => {
		docListeners.clear()
		activeDoc.activeElement = null
		webextEnv.browser.runtime.sendMessage = origSendMessage
		webextEnv.resetRecorded()
	})

	it('opens editable and readonly tasks in-panel without spawning popup windows, submits via Enter, and resets cleanly between tasks', async () => {
		const dom = buildPanelEditModalDom()
		activeDoc.body = dom.body

		const editedCalls: any[] = []
		webextEnv.browser.runtime.sendMessage = async (msg: any) => {
			if (msg?.remoteProxyId === 'BackgroundRemote' && msg?.name === 'getEditDialogInitData') {
				return {
					settings: {
						showAddPaused: false,
						maxThreads: 4,
						minChunkSize: 1024,
						maxRetries: 5,
						rememberLastNetworkOptions: false,
						filenameTemplate: '*name*',
						filenameMissingTitleMode: 'strip',
						legacyFilenameDetectURLEncoded: true,
						legacyFilenameDetectNonStandardURLEncoded: false,
						legacyFilenameEncoding: '',
						monitorDownloadShowBuiltinActions: false,
					},
					os: 'mac',
					fallbackEncoding: 'UTF-8',
				}
			}
			if (msg?.remoteProxyId === 'BackgroundRemote' && msg?.name === 'editTaskData') {
				editedCalls.push(msg.args)
				return undefined
			}
			return origSendMessage(msg)
		}

		const modalCtrl = createPanelEditModal(dom.modal as any)
		try {
			// Wait for non-blocking preload to finish so open() is synchronous
			await new Promise(r => setTimeout(r, 10))

			// 1) Open completed (readonly) task A with referrer + checksum
			const taskA: any = {
				...TaskData.default(),
				state: 'completed',
				url: 'https://example.com/a.zip',
				referrer: 'https://example.com/page',
				checksum: 'a'.repeat(40),
				filenameTemplate: 'a.zip',
				filename: 'a.zip',
				maxThreads: 8,
				minChunkSize: 512,
				maxRetries: 2,
			}
			await modalCtrl.open(1, taskA)
			assert.equal(dom.modal.hidden, false)
			assert.equal(dom.body.classList.contains('editing-task'), true)
			assert.equal(dom.form.classList.contains('readonly'), true)
			assert.equal(dom.form.querySelector('.submit')!.disabled, true)
			assert.equal(recorded.windowsCreateCalls.length, 0)

			// Enter in readonly does not submit
			activeDoc.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', bubbles: true }))
			assert.equal(editedCalls.length, 0)

			// Escape closes only the modal, not browser window
			activeDoc.dispatchEvent(new FakeEvent('keydown', { key: 'Escape', bubbles: true }))
			assert.equal(dom.modal.hidden, true)
			assert.equal(dom.body.classList.contains('editing-task'), false)
			assert.equal(recorded.windowsRemoveCalls.length, 0)

			// 2) Open editable task B without referrer/checksum -> task A state does NOT leak
			const taskB: any = {
				...TaskData.default(),
				state: 'paused',
				url: 'https://example.com/b.zip',
				filenameTemplate: '*name*',
				filename: 'b.zip',
				totalSize: 123,
				maxThreads: 4,
				minChunkSize: 1024,
				maxRetries: 5,
			}
			await modalCtrl.open(2, taskB)
			assert.equal(dom.modal.hidden, false)
			assert.equal(dom.form.classList.contains('readonly'), false)
			assert.equal(dom.form.querySelector('[data-key="referrer"]')!.value, '')
			assert.equal(dom.form.querySelector('[data-key="checksum"]')!.value, '')
			assert.equal(dom.form.querySelector('[data-key="url"]')!.readOnly, false)
			assert.equal(dom.form.querySelector('.submit')!.disabled, false)
			assert.equal(activeDoc.activeElement, dom.form.querySelector('.submit'))
			const url = dom.form.querySelector('[data-key="url"]')!
			const fileSize = dom.form.querySelector('.file-size-span')!
			url.dispatchEvent(new FakeEvent('input'))
			assert.equal(fileSize.classList.contains('obsolete'), true)

			// Enter submits editTaskData(2, ...) and closes modal cleanly
			activeDoc.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', bubbles: true }))
			await new Promise(r => setTimeout(r, 10))
			assert.equal(editedCalls.length, 1)
			assert.equal(editedCalls[0][0], 2)
			assert.equal(editedCalls[0][1].url, 'https://example.com/b.zip')
			assert.equal(dom.modal.hidden, true)
			assert.equal(recorded.windowsRemoveCalls.length, 0)

			// 3) External task removal closes modal when editing that task
			await modalCtrl.open(3, { ...taskB, url: 'https://example.com/c.zip' })
			assert.equal(dom.modal.hidden, false)
			assert.equal(fileSize.classList.contains('obsolete'), false)
			url.dispatchEvent(new FakeEvent('input'))
			assert.equal(fileSize.classList.contains('obsolete'), true)
			modalCtrl.handleTaskRemoved(999)
			assert.equal(dom.modal.hidden, false)
			modalCtrl.handleTaskRemoved(3)
			assert.equal(dom.modal.hidden, true)
		} finally {
			modalCtrl.cleanup()
		}
	})

	it('cannot apply a delayed duplicate edit to another task', async () => {
		const dom = buildPanelEditModalDom()
		activeDoc.body = dom.body
		let finish!: (response: unknown) => void
		const delayed = new Promise(resolve => { finish = resolve })
		const editedTaskIds: number[] = []
		webextEnv.browser.runtime.sendMessage = async msg => {
			if (msg.name === 'getEditDialogInitData') {
				return { settings: new Settings(), os: 'mac', fallbackEncoding: 'UTF-8' }
			}
			if (msg.name === 'editTaskData') {
				editedTaskIds.push(msg.args[0])
				return delayed
			}
			return origSendMessage(msg)
		}
		const modalCtrl = createPanelEditModal(dom.modal as any)
		const task: TaskData = { ...TaskData.default(), state: 'paused' }
		try {
			await modalCtrl.open(1, { ...task, url: 'https://example.com/a.zip' })
			dom.form.querySelector('[data-key="url"]')!.value = 'https://example.com/duplicate.zip'
			dom.form.querySelector('.submit')!.click()
			modalCtrl.close()
			await modalCtrl.open(2, { ...task, url: 'https://example.com/b.zip' })

			finish({ outcome: 'duplicate', reasons: [{ kind: 'task', state: 'paused' }] })
			await new Promise(resolve => setTimeout(resolve, 0))
			const duplicateRows = dom.form.querySelector('.submission-duplicates')!
			duplicateRows.children[0]?.children[1]?.click()
			assert.deepEqual(editedTaskIds, [1])
			assert.equal(dom.modal.hidden, false)
			assert.equal(duplicateRows.children.length, 0)
		} finally {
			modalCtrl.cleanup()
		}
	})

	it('cancels an Edit request whose task is removed while context is pending', async () => {
		const dom = buildPanelEditModalDom()
		activeDoc.body = dom.body
		let finish!: (ctx: EditDialogInitData) => void
		const delayed = new Promise<EditDialogInitData>(resolve => { finish = resolve })
		webextEnv.browser.runtime.sendMessage = msg =>
			msg.name === 'getEditDialogInitData' ? delayed : origSendMessage(msg)

		const modalCtrl = createPanelEditModal(dom.modal as any)
		try {
			const open = modalCtrl.open(42, { ...TaskData.default(), state: 'paused' })
			modalCtrl.handleTaskRemoved(42)
			finish({ settings: new Settings(), os: 'mac', fallbackEncoding: 'UTF-8' })
			await open
			assert.equal(dom.modal.hidden, true)
			assert.equal(modalCtrl.activeTaskId, undefined)
		} finally {
			modalCtrl.cleanup()
		}
	})

	it('uses stored filename settings when the initial edit context request fails', async () => {
		const dom = buildPanelEditModalDom()
		activeDoc.body = dom.body
		await webextEnv.setStorage({ legacyFilenameDetectURLEncoded: false })
		let requests = 0
		webextEnv.browser.runtime.sendMessage = async msg => {
			if (msg.name === 'getEditDialogInitData') {
				requests++
				throw new Error('Edit context unavailable')
			}
			return origSendMessage(msg)
		}
		const modalCtrl = createPanelEditModal(dom.modal as any)
		try {
			await modalCtrl.open(1, {
				...TaskData.default(), state: 'paused',
				url: 'https://example.com/Annual%20Budget.pdf', filenameTemplate: '*name*',
			})
			assert.equal(requests, 1)
			assert.equal(dom.modal.hidden, false)
			assert.equal(dom.form.querySelector('.submit')!.disabled, false)
			const options = dom.form.querySelector('.filename-suggestion-select')!.children
			assert.equal(options.find(option => option.value === '*name*')?.textContent, 'Annual_20Budget.pdf')
		} finally {
			modalCtrl.cleanup()
			await webextEnv.clearStorage()
		}
	})

	it('ignores a delayed context response after a settings change', async () => {
		const dom = buildPanelEditModalDom()
		activeDoc.body = dom.body
		let finish!: (ctx: EditDialogInitData) => void
		const delayed = new Promise<EditDialogInitData>(resolve => { finish = resolve })
		webextEnv.browser.runtime.sendMessage = msg =>
			msg.name === 'getEditDialogInitData' ? delayed : origSendMessage(msg)

		const modalCtrl = createPanelEditModal(dom.modal as any)
		const task: TaskData = {
			...TaskData.default(), state: 'paused',
			url: 'https://example.com/Annual%20Budget.pdf', filenameTemplate: '*name*',
		}
		const assertPreview = () => {
			const options = dom.form.querySelector('.filename-suggestion-select')!.children
			const preview = options.filter(option => option.value === '*name*').pop()
			assert.equal(preview?.textContent, 'Annual_20Budget.pdf')
		}
		try {
			await webextEnv.setStorage({ legacyFilenameDetectURLEncoded: false })
			await modalCtrl.open(1, task)
			assertPreview()
			modalCtrl.close()

			finish({ settings: new Settings(), os: 'mac', fallbackEncoding: 'UTF-8' })
			await new Promise(resolve => setTimeout(resolve, 0))
			await modalCtrl.open(2, task)
			assertPreview()
		} finally {
			modalCtrl.cleanup()
			await webextEnv.clearStorage()
		}
	})
})
