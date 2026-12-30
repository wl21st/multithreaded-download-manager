import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv, recorded } from '../helpers/webext-env.js'

class FakeClassList {
	private set = new Set<string>()
	constructor(private el: FakeNode) { }
	add(...tokens: string[]) {
		for (const t of tokens) this.set.add(t)
		this.sync()
	}
	remove(...tokens: string[]) {
		for (const t of tokens) this.set.delete(t)
		this.sync()
	}
	toggle(token: string, force?: boolean) {
		const next = force === undefined ? !this.set.has(token) : Boolean(force)
		if (next) this.set.add(token)
		else this.set.delete(token)
		this.sync()
		return next
	}
	contains(token: string) {
		return this.set.has(token)
	}
	private sync() {
		if (this.set.size) this.el.attributesMap.set('class', [...this.set].join(' '))
		else this.el.attributesMap.delete('class')
	}
}

class FakeEvent {
	type: string
	bubbles: boolean
	key: string
	isComposing: boolean
	ctrlKey: boolean
	metaKey: boolean
	altKey: boolean
	shiftKey: boolean
	defaultPrevented = false
	propagationStopped = false
	target: any = null
	detail: any
	constructor(type: string, init: {
		bubbles?: boolean
		detail?: any
		key?: string
		isComposing?: boolean
		ctrlKey?: boolean
		metaKey?: boolean
		altKey?: boolean
		shiftKey?: boolean
	} = {}) {
		this.type = type
		this.bubbles = Boolean(init.bubbles)
		this.detail = init.detail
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

class FakeNode {
	tagName = 'DIV'
	id = ''
	parentNode: FakeNode | null = null
	parentElement: FakeNode | null = null
	children: FakeNode[] = []
	attributesMap = new Map<string, string>()
	classList = new FakeClassList(this)
	dataset: Record<string, string> = {}
	hidden = false
	disabled = false
	type = ''
	private _value = ''
	private _checked = false
	indeterminate = false
	private _textContent = ''
	innerText = ''
	scrollTop = 0
	offsetTop = 0
	validationMessage = ''
	reportedValidities: string[] = []
	private listeners = new Map<string, ((e: any) => void)[]>()

	get value() { return this._value }
	set value(v: string) { this._value = v }
	get checked() { return this._checked }
	set checked(v: boolean) { this._checked = v }
	get textContent() { return this._textContent }
	set textContent(value: string) {
		this._textContent = value
		this.children.length = 0
	}

	get innerHTML() { return '' }
	set innerHTML(_v: string) {
		this.children.length = 0
	}

	get firstElementChild(): FakeNode | null {
		return this.children[0] ?? null
	}
	get previousElementSibling(): FakeNode | null {
		if (!this.parentElement) return null
		const idx = this.parentElement.children.indexOf(this)
		return idx > 0 ? this.parentElement.children[idx - 1] : null
	}
	get selectedOptions(): FakeNode[] {
		return this.children.filter(c => c.value === this.value)
	}

	hasAttribute(name: string) { return this.attributesMap.has(name) }
	getAttribute(name: string) { return this.attributesMap.get(name) ?? null }
	setAttribute(name: string, value: string) {
		this.attributesMap.set(name, String(value))
		if (name === 'id') this.id = String(value)
		if (name === 'class') {
			this.classList = new FakeClassList(this)
			for (const cls of String(value).split(/\s+/).filter(Boolean)) this.classList.add(cls)
		}
		if (name.startsWith('data-')) {
			const key = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
			this.dataset[key] = String(value)
		}
		this.attributeChangedCallback?.(name, '', String(value))
	}
	removeAttribute(name: string) {
		const old = this.attributesMap.get(name) ?? ''
		this.attributesMap.delete(name)
		this.attributeChangedCallback?.(name, old, null as any)
	}
	attributeChangedCallback?(_name: string, _oldValue: string, _newValue: string): void

	appendChild<T extends FakeNode>(child: T): T {
		if (child instanceof FakeDocumentFragment) {
			for (const c of [...child.children]) this.appendChild(c)
			return child
		}
		child.parentNode = this
		child.parentElement = this
		this.children.push(child)
		return child
	}
	append(...nodes: FakeNode[]) {
		for (const n of nodes) this.appendChild(n)
	}
	insertBefore<T extends FakeNode>(node: T, ref: FakeNode | null): T {
		if (!ref) return this.appendChild(node)
		const idx = this.children.indexOf(ref)
		if (idx === -1) return this.appendChild(node)
		node.parentNode = this
		node.parentElement = this
		this.children.splice(idx, 0, node)
		return node
	}

	addEventListener(type: string, fn: (e: any) => void) {
		const arr = this.listeners.get(type) || []
		arr.push(fn)
		this.listeners.set(type, arr)
	}
	dispatchEvent(event: any): boolean {
		if (!event.target) { try { event.target = this } catch { } }
		let cur: FakeNode | null = this
		let reachedRoot = false
		while (cur) {
			for (const fn of [...(cur.listeners.get(event.type) || [])]) {
				fn(event)
			}
			if (cur === activeDocument) reachedRoot = true
			if (!event.bubbles || event.propagationStopped) break
			cur = cur.parentElement
		}
		if (reachedRoot && event.bubbles && !event.propagationStopped) {
			for (const fn of [...(docListeners.get(event.type) || [])]) {
				fn(event)
			}
		}
		return !event.defaultPrevented
	}
	focus() {
		if ((globalThis as any).document) {
			;(globalThis as any).document.activeElement = this
		}
	}
	checkValidity() { return true }
	setCustomValidity(message: string) { this.validationMessage = message }
	reportValidity() {
		if (this.validationMessage) this.reportedValidities.push(this.validationMessage)
		return !this.validationMessage
	}

	click() {
		this.dispatchEvent(new FakeEvent('click', { bubbles: true }))
		if (this.type === 'submit' || this.classList.contains('submit')) {
			const form = this.closest('form')
			form?.dispatchEvent(new FakeEvent('submit', { bubbles: true }))
		}
	}

	matchesSingle(sel: string): boolean {
		const s = sel.trim()
		if (s === '*') return true
		const notActive = s.endsWith(':not([hidden])')
		const base = notActive ? s.slice(0, -':not([hidden])'.length) : s
		if (notActive && this.hidden) return false

		if (base.startsWith('#')) return this.id === base.slice(1)
		if (base.startsWith('.')) return this.classList.contains(base.slice(1))
		const attrBracket = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(base)
		if (attrBracket) {
			const attr = attrBracket[1]
			const val = attrBracket[2]
			if (!this.hasAttribute(attr)) return false
			return val === undefined ? true : this.getAttribute(attr) === val
		}
		const tagAttr = /^([a-z0-9-]+)\[([a-z-]+)\]$/.exec(base)
		if (tagAttr) {
			return this.tagName.toLowerCase() === tagAttr[1].toLowerCase() && this.hasAttribute(tagAttr[2])
		}
		const tagClass = /^([a-z0-9-]+)\.([a-z0-9_-]+)$/i.exec(base)
		if (tagClass) {
			return this.tagName.toLowerCase() === tagClass[1].toLowerCase() && this.classList.contains(tagClass[2])
		}
		return this.tagName.toLowerCase() === base.toLowerCase()
	}

	matchesSelector(selector: string): boolean {
		const parts = selector.trim().split(/\s+/)
		if (parts.length === 1) return this.matchesSingle(parts[0])
		if (!this.matchesSingle(parts[parts.length - 1])) return false
		// Handle direct-child `>` or descendant matching
		let idx = parts.length - 2
		let cur: FakeNode | null = this.parentElement
		while (idx >= 0) {
			if (parts[idx] === '>') {
				idx--
				if (!cur || !cur.matchesSingle(parts[idx])) return false
				cur = cur.parentElement
				idx--
			} else {
				while (cur && !cur.matchesSingle(parts[idx])) cur = cur.parentElement
				if (!cur) return false
				cur = cur.parentElement
				idx--
			}
		}
		return true
	}

	querySelectorAll(selector: string): FakeNode[] {
		const out: FakeNode[] = []
		const walk = (node: FakeNode) => {
			for (const c of node.children) {
				if (c.matchesSelector(selector)) out.push(c)
				walk(c)
			}
		}
		walk(this)
		return out
	}
	querySelector(selector: string): FakeNode | null {
		return this.querySelectorAll(selector)[0] ?? null
	}
	getElementsByClassName(className: string): FakeNode[] {
		const classes = className.trim().split(/\s+/).filter(Boolean)
		return this.querySelectorAll(classes.map(c => `.${c}`).join(''))
	}
	closest(selector: string): FakeNode | null {
		const parts = selector.split(',').map(s => s.trim()).filter(Boolean)
		let cur: FakeNode | null = this
		while (cur) {
			if (parts.some(p => cur!.matchesSelector(p))) return cur
			cur = cur.parentElement
		}
		return null
	}
	cloneDeep(): FakeNode {
		const Cls = this.constructor as { new(): FakeNode }
		const copy = new Cls()
		copy.tagName = this.tagName
		copy.id = this.id
		copy.hidden = this.hidden
		copy.disabled = this.disabled
		copy.type = this.type
		copy.value = this.value
		copy.checked = this.checked
		copy.textContent = this.textContent
		copy.dataset = { ...this.dataset }
		for (const [k, v] of this.attributesMap) copy.setAttribute(k, v)
		for (const c of this.children) copy.appendChild(c.cloneDeep())
		return copy
	}
}

class FakeDocumentFragment extends FakeNode { }
class FakeHTMLElement extends FakeNode { }
class FakeHTMLFormElement extends FakeHTMLElement {
	tagName = 'FORM'
}
class FakeHTMLTableRowElement extends FakeHTMLElement {
	tagName = 'TR'
}

const registry = new Map<string, { ctor: any; options?: { extends?: string } }>()
let activeDocument: any
const docListeners = new Map<string, ((e: any) => void)[]>()

function makeElement(tagName: string, isAttr?: string): FakeNode {
	const lower = tagName.toLowerCase()
	if (isAttr && registry.has(isAttr)) {
		const el = new (registry.get(isAttr)!.ctor)()
		el.tagName = lower.toUpperCase()
		el.setAttribute('is', isAttr)
		return el
	}
	if (registry.has(lower)) {
		const el = new (registry.get(lower)!.ctor)()
		el.tagName = lower.toUpperCase()
		return el
	}
	const el = lower === 'form' ? new FakeHTMLFormElement() :
		lower === 'tr' ? new FakeHTMLTableRowElement() : new FakeHTMLElement()
	el.tagName = lower.toUpperCase()
	return el
}

function buildTaskFormDom(): FakeHTMLFormElement {
	const form = makeElement('form', 'task-form') as FakeHTMLFormElement
	form.classList.add('task-form')
	form.setAttribute('class', 'task-form')

	const createInput = (key: string) => {
		const label = makeElement('label')
		label.classList.add('input-label')
		const input = makeElement('input')
		input.setAttribute('data-key', key)
		label.appendChild(input)
		form.appendChild(label)
		return input
	}
	createInput('url')
	createInput('referrer')
	createInput('filenameTemplate')
	createInput('checksum')

	const suggestionsLabel = makeElement('label')
	suggestionsLabel.classList.add('input-label')
	suggestionsLabel.classList.add('filename-suggestions-label')
	suggestionsLabel.hidden = true
	const suggestionSelect = makeElement('select')
	suggestionSelect.classList.add('filename-suggestion-select')
	suggestionsLabel.appendChild(suggestionSelect)
	form.appendChild(suggestionsLabel)

	const templateTools = makeElement('div')
	templateTools.classList.add('filename-template-tools')
	const presetSelect = makeElement('select')
	presetSelect.classList.add('filename-preset-select')
	const placeholderSelect = makeElement('select')
	placeholderSelect.classList.add('filename-placeholder-select')
	templateTools.appendChild(presetSelect)
	templateTools.appendChild(placeholderSelect)
	form.appendChild(templateTools)

	const net = makeElement('details')
	net.classList.add('network-options')
	for (const key of ['maxThreads', 'minChunkSize', 'maxRetries']) {
		const input = makeElement('input')
		input.setAttribute('data-key', key)
		net.appendChild(input)
	}
	form.appendChild(net)

	const failures = makeElement('div')
	failures.classList.add('submission-failures')
	failures.hidden = true
	const errors = makeElement('ul')
	errors.classList.add('submission-errors')
	failures.appendChild(errors)
	const duplicates = makeElement('ul')
	duplicates.classList.add('submission-duplicates')
	failures.appendChild(duplicates)
	const retryButton = makeElement('button')
	retryButton.classList.add('retry-failed')
	retryButton.type = 'button'
	failures.appendChild(retryButton)
	form.appendChild(failures)

	const fileSizeLabel = makeElement('label')
	fileSizeLabel.classList.add('file-size-label')
	fileSizeLabel.hidden = true
	const fileSize = makeElement('span')
	fileSize.classList.add('file-size-span')
	const fileSizeValue = makeElement('span')
	fileSizeValue.classList.add('file-size-value')
	fileSize.appendChild(fileSizeValue)
	fileSizeLabel.appendChild(fileSize)
	form.appendChild(fileSizeLabel)

	const destLabel = makeElement('label')
	destLabel.classList.add('destination-label')
	destLabel.hidden = true
	const destValue = makeElement('span')
	destValue.classList.add('destination-value')
	destLabel.appendChild(destValue)
	form.appendChild(destLabel)

	const origLabel = makeElement('label')
	origLabel.classList.add('original-filename-label')
	origLabel.hidden = true
	const origValue = makeElement('span')
	origValue.classList.add('original-filename')
	origLabel.appendChild(origValue)
	form.appendChild(origLabel)

	const saveRecovery = makeElement('p')
	saveRecovery.classList.add('save-recovery')
	saveRecovery.hidden = true
	form.appendChild(saveRecovery)

	const copyBtn = makeElement('button')
	copyBtn.classList.add('copy-address')
	copyBtn.type = 'button'
	form.appendChild(copyBtn)

	for (const type of ['default', 'open', 'save']) {
		const btn = makeElement('button')
		btn.classList.add(`continue-${type}`)
		btn.type = 'button'
		form.appendChild(btn)
	}

	const cancelBtn = makeElement('button')
	cancelBtn.classList.add('cancel')
	cancelBtn.type = 'button'
	form.appendChild(cancelBtn)

	const addPausedBtn = makeElement('button')
	addPausedBtn.classList.add('add-paused')
	addPausedBtn.type = 'button'
	addPausedBtn.hidden = true
	form.appendChild(addPausedBtn)

	const submitBtn = makeElement('button')
	submitBtn.classList.add('submit')
	submitBtn.type = 'submit'
	const spanNormal = makeElement('span')
	spanNormal.classList.add('if-not-editing')
	spanNormal.classList.add('if-not-submit-paused')
	spanNormal.setAttribute('data-i18n', 'download')
	const spanPaused = makeElement('span')
	spanPaused.classList.add('if-not-editing')
	spanPaused.classList.add('if-submit-paused')
	spanPaused.setAttribute('data-i18n', 'addPaused')
	submitBtn.appendChild(spanNormal)
	submitBtn.appendChild(spanPaused)
	form.appendChild(submitBtn)

	return form
}

function buildListProviderTemplate(): FakeNode {
	const tpl = makeElement('template') as any
	tpl.id = 'list-url-provider-template'
	const content = new FakeDocumentFragment()

	const filter = makeElement('input')
	filter.classList.add('url-list-filter')
	const filterClear = makeElement('div')
	filterClear.classList.add('url-list-filter-clear')
	const inner = makeElement('div')
	inner.classList.add('url-list-inner')
	const table = makeElement('table')
	table.classList.add('url-list')
	const selectAll = makeElement('input')
	selectAll.classList.add('url-list-select-all')
	selectAll.type = 'checkbox'
	const tbody = makeElement('tbody')
	const loading = makeElement('div')
	loading.classList.add('url-list-loading')

	table.appendChild(selectAll)
	table.appendChild(tbody)
	inner.appendChild(table)
	content.append(filter, filterClear, inner, loading)
	tpl.content = content
	return tpl
}

function buildListItemTemplate(): FakeNode {
	const tpl = makeElement('template') as any
	tpl.id = 'url-list-item-template'
	const content = new FakeDocumentFragment()
	const tdCheck = makeElement('td')
	const cb = makeElement('input')
	cb.classList.add('url-list-item-checkbox')
	cb.type = 'checkbox'
	tdCheck.appendChild(cb)
	const tdText = makeElement('td')
	tdText.classList.add('url-list-item-text')
	const tdUrl = makeElement('td')
	tdUrl.classList.add('url-list-item-url')
	content.append(tdCheck, tdText, tdUrl)
	tpl.content = content
	return tpl
}

function buildCreateDocumentDom() {
	const root = makeElement('body')
	const referrerSelect = makeElement('select')
	referrerSelect.id = 'referrer-select'
	root.appendChild(referrerSelect)

	const tabs = makeElement('x-tabs')
	tabs.id = 'url-providers'
	const nav = makeElement('x-tabs-nav')
	const main = makeElement('x-tabs-main')

	const makeTabAndPage = (providerTag: string, active = false) => {
		const tab = makeElement('x-tab')
		const page = makeElement('x-page')
		const provider = makeElement(providerTag)
		if (providerTag === 'address-url-provider') {
			const ta = makeElement('textarea')
			ta.classList.add('address-input')
			provider.appendChild(ta)
		} else if (providerTag === 'convert-url-provider') {
			const cb1 = makeElement('input')
			cb1.classList.add('convert-remove-after-import')
			const cb2 = makeElement('input')
			cb2.classList.add('convert-show-completed')
			provider.append(cb1, cb2)
		}
		page.appendChild(provider)
		nav.appendChild(tab)
		main.appendChild(page)
		if (active) {
			tab.setAttribute('active', '')
			page.setAttribute('active', '')
		}
		return { page, provider }
	}

	const addr = makeTabAndPage('address-url-provider', true)
	const conv = makeTabAndPage('convert-url-provider', false)
	const link = makeTabAndPage('link-url-provider', false)
	const media = makeTabAndPage('media-url-provider', false)
	tabs.append(nav, main)
	root.appendChild(tabs)

	const form = buildTaskFormDom()
	root.appendChild(form)

	root.appendChild(buildListProviderTemplate())
	root.appendChild(buildListItemTemplate())

	return {
		root,
		referrerSelect,
		form,
		addrProvider: addr.provider as any,
		convProvider: conv.provider as any,
		linkProvider: link.provider as any,
		mediaProvider: media.provider as any,
	}
}

describe('src/dialog/create.ts & src/dialog/task-form.ts', () => {
	let origDocument: any
	let origHTMLElement: any
	let origHTMLFormElement: any
	let origHTMLTableRowElement: any
	let origCustomElements: any
	let origCustomEvent: any
	let origCSS: any
	let origNavigatorDesc: PropertyDescriptor | undefined
	let origTabsQuery: any
	let origTabsGet: any
	let origTabsExecuteScript: any
	let origSendMessage: any
	let origDownloadsSearch: any

	let TaskFormElement!: typeof import('../../src/dialog/task-form.js').TaskFormElement
	let parseCreateDialogParams!: typeof import('../../src/dialog/create.js').parseCreateDialogParams
	let initCreateDialog!: typeof import('../../src/dialog/create.js').initCreateDialog
	let initEditDialog!: typeof import('../../src/dialog/edit.js').initEditDialog

	before(async () => {
		const g = globalThis as any
		origDocument = g.document
		origHTMLElement = g.HTMLElement
		origHTMLFormElement = g.HTMLFormElement
		origHTMLTableRowElement = g.HTMLTableRowElement
		origCustomElements = g.customElements
		origCustomEvent = g.CustomEvent
		origCSS = g.CSS
		origNavigatorDesc = Object.getOwnPropertyDescriptor(g, 'navigator')
		origTabsQuery = webextEnv.browser.tabs.query
		origTabsGet = webextEnv.browser.tabs.get
		origTabsExecuteScript = webextEnv.browser.tabs.executeScript
		origSendMessage = webextEnv.browser.runtime.sendMessage
		origDownloadsSearch = webextEnv.browser.downloads.search

		g.HTMLElement = FakeHTMLElement
		g.HTMLFormElement = FakeHTMLFormElement
		g.HTMLTableRowElement = FakeHTMLTableRowElement
		g.CustomEvent = FakeEvent
		g.CSS = { escape: (s: string) => s }
		Object.defineProperty(g, 'navigator', {
			configurable: true,
			value: {
				clipboard: {
					readText: async () => '',
					writeText: async () => { },
				},
			},
		})
		g.customElements = {
			define(name: string, ctor: any, options?: { extends?: string }) {
				registry.set(name, { ctor, options })
			},
		}
		activeDocument = buildCreateDocumentDom().root
		g.document = {
			get body() { return activeDocument },
			activeElement: null,
			getElementById: (id: string) => activeDocument.querySelector(`#${id}`),
			querySelector: (sel: string) => activeDocument.querySelector(sel),
			querySelectorAll: (sel: string) => activeDocument.querySelectorAll(sel),
			createElement: (tag: string) => makeElement(tag),
			importNode: (node: FakeNode) => node.cloneDeep(),
			addEventListener: (type: string, fn: (e: any) => void) => {
				const arr = docListeners.get(type) || []
				arr.push(fn)
				docListeners.set(type, arr)
			},
			removeEventListener: (type: string, fn: (e: any) => void) => {
				const arr = docListeners.get(type)
				if (!arr) return
				const idx = arr.indexOf(fn)
				if (idx !== -1) arr.splice(idx, 1)
			},
			dispatchEvent: (event: any) => {
				if (!event.target) event.target = activeDocument
				for (const fn of [...(docListeners.get(event.type) || [])]) fn(event)
				return !event.defaultPrevented
			},
		}

		// Prevent auto-init when importing create.ts / edit.ts by clearing activeDocument temporarily
		const savedActive = activeDocument
		activeDocument = new FakeNode()
		const tfMod = await import('../../src/dialog/task-form.js')
		TaskFormElement = tfMod.TaskFormElement
		const createMod = await import('../../src/dialog/create.js')
		parseCreateDialogParams = createMod.parseCreateDialogParams
		initCreateDialog = createMod.initCreateDialog
		const editMod = await import('../../src/dialog/edit.js')
		initEditDialog = editMod.initEditDialog
		activeDocument = savedActive
	})

	after(() => {
		const g = globalThis as any
		g.document = origDocument
		g.HTMLElement = origHTMLElement
		g.HTMLFormElement = origHTMLFormElement
		g.HTMLTableRowElement = origHTMLTableRowElement
		g.customElements = origCustomElements
		g.CustomEvent = origCustomEvent
		g.CSS = origCSS
		if (origNavigatorDesc) Object.defineProperty(g, 'navigator', origNavigatorDesc)
		else delete g.navigator
		webextEnv.browser.tabs.query = origTabsQuery
		webextEnv.browser.tabs.get = origTabsGet
		webextEnv.browser.tabs.executeScript = origTabsExecuteScript
		webextEnv.browser.runtime.sendMessage = origSendMessage
		webextEnv.browser.downloads.search = origDownloadsSearch
	})

	afterEach(async () => {
		docListeners.clear()
		;(globalThis as any).document.activeElement = null
		webextEnv.browser.tabs.query = origTabsQuery
		webextEnv.browser.tabs.get = origTabsGet
		webextEnv.browser.tabs.executeScript = origTabsExecuteScript
		webextEnv.browser.runtime.sendMessage = origSendMessage
		webextEnv.browser.downloads.search = origDownloadsSearch
		await webextEnv.setStorage({ showAddPaused: false, rememberLastNetworkOptions: false })
		webextEnv.resetRecorded()
	})

	it('validates create dialog parameters and enforces mode allowlist and sourceTabId parsing (1.1)', () => {
		assert.deepEqual(
			parseCreateDialogParams('moz-extension://id/dialog/create.html'),
			{
				selectedLinks: false,
				convert: false,
				submissionMode: 'download',
				sourceTabRequested: false,
				sourceTabId: undefined,
			}
		)

		assert.deepEqual(
			parseCreateDialogParams('moz-extension://id/dialog/create.html?selectedLinks=1&mode=paused&sourceTabId=42'),
			{
				selectedLinks: true,
				convert: false,
				submissionMode: 'paused',
				sourceTabRequested: true,
				sourceTabId: 42,
			}
		)

		// Invalid mode values cannot select arbitrary behavior
		for (const badMode of ['PAUSED', 'options', 'manager', '__proto__', '']) {
			const parsed = parseCreateDialogParams(`moz-extension://id/dialog/create.html?mode=${encodeURIComponent(badMode)}`)
			assert.equal(parsed.submissionMode, 'download')
		}

		// Malformed or negative sourceTabId marks sourceTabRequested without substituting a number
		for (const badTab of ['-1', 'abc', '1.5', '', '99999999999999999999']) {
			const parsed = parseCreateDialogParams(`moz-extension://id/dialog/create.html?sourceTabId=${encodeURIComponent(badTab)}`)
			assert.equal(parsed.sourceTabRequested, true)
			assert.equal(parsed.sourceTabId, undefined)
		}
		assert.equal(parseCreateDialogParams('moz-extension://id/dialog/create.html?sourceTabId=0').sourceTabId, 0)
	})

	it('pins invoking sourceTabId across focus changes and reports unavailable source errors without tab substitution (1.1)', async () => {
		const dom = buildCreateDocumentDom()
		activeDocument = dom.root
		const executedTabs: number[] = []

		webextEnv.browser.tabs.query = async () => [
			{ id: 10, title: 'Invoking Tab', url: 'https://source.example/page', lastAccessed: 100 },
			{ id: 20, title: 'Focused Later', url: 'https://other.example/page', lastAccessed: 99999 },
		] as any
		webextEnv.browser.tabs.executeScript = async (tabId: number) => {
			executedTabs.push(tabId)
			return [[
				{ url: 'https://cdn.example/a.zip', text: 'A', isSelected: true },
				{ url: 'https://cdn.example/b.zip', text: 'B' },
			]]
		}

		await initCreateDialog('moz-extension://id/dialog/create.html?selectedLinks=1&mode=paused&sourceTabId=10')
		// Flush microtasks for async update()
		await new Promise(r => setTimeout(r, 10))

		assert.equal(dom.referrerSelect.value, '10')
		assert.deepEqual(executedTabs, [10])
		assert.equal(dom.linkProvider.usePreselectedData, true)
		assert.equal((dom.form as any).getSubmissionMode(), 'paused')

		// Missing/closed sourceTabId does NOT fall back to tab 20 and reports closed-page error
		const domMissing = buildCreateDocumentDom()
		activeDocument = domMissing.root
		const missingExecuted: number[] = []
		webextEnv.browser.tabs.get = async (id: number) => {
			throw new Error(`Invalid tab ID: ${id}`)
		}
		webextEnv.browser.tabs.executeScript = async (tabId: number) => {
			missingExecuted.push(tabId)
			throw new Error(`Invalid tab ID: ${tabId}`)
		}

		await initCreateDialog('moz-extension://id/dialog/create.html?selectedLinks=1&mode=paused&sourceTabId=99')
		await new Promise(r => setTimeout(r, 10))

		assert.equal(domMissing.referrerSelect.value, '99')
		assert.deepEqual(missingExecuted, [99])
		const selectAllMissing = domMissing.linkProvider.querySelector('.url-list-select-all') as any
		assert.ok(selectAllMissing.reportedValidities.includes('This page has been closed.'))
		assert.deepEqual(domMissing.linkProvider.get(), [])
	})

	it('supports per-form paused submission via button click and Enter, isolated across concurrent forms (1.2, 1.3)', async () => {
		await webextEnv.setStorage({ showAddPaused: true })

		const domPaused = buildCreateDocumentDom()
		const domOrdinary = buildCreateDocumentDom()
		const formPaused = domPaused.form as any as InstanceType<typeof TaskFormElement>
		const formOrdinary = domOrdinary.form as any as InstanceType<typeof TaskFormElement>

		const createdPayloads: any[] = []
		webextEnv.browser.runtime.sendMessage = async (msg: any) => {
			if (msg?.remoteProxyId === 'BackgroundRemote' && msg?.name === 'createTasks') {
				createdPayloads.push(...msg.args[0])
				return msg.args[0].map((_: any, i: number) => ({ outcome: 'created', taskId: i + 1 }))
			}
			return undefined
		}

		formPaused.init()
		for (const k of ['url', 'referrer']) (formPaused as any).querySelector(`[data-key="${k}"]`).disabled = true
		formPaused.setSubmissionMode('paused')
		formPaused.getDataList = () => [{ url: 'https://example.com/1.zip', referrer: 'https://example.com/' }]

		formOrdinary.init()
		for (const k of ['url', 'referrer']) (formOrdinary as any).querySelector(`[data-key="${k}"]`).disabled = true
		formOrdinary.getDataList = () => [{ url: 'https://example.com/2.zip', referrer: 'https://example.com/' }]

		// Wait for async remoteSettings.get('showAddPaused') to resolve on both forms
		await new Promise(r => setTimeout(r, 15))

		// Paused form hides redundant secondary Add paused button even when showAddPaused is true
		assert.equal((formPaused as any).classList.contains('submit-paused'), true)
		assert.equal((formPaused as any).querySelector('.add-paused').hidden, true)
		// Ordinary form preserves secondary Add paused button when showAddPaused is true
		assert.equal((formOrdinary as any).classList.contains('submit-paused'), false)
		assert.equal((formOrdinary as any).querySelector('.add-paused').hidden, false)

		// 1) Primary button click on paused form creates paused task
		;(formPaused as any).querySelector('.submit').click()
		assert.equal(createdPayloads.length, 1)
		assert.equal(createdPayloads[0].state, 'paused')
		assert.equal(createdPayloads[0].url, 'https://example.com/1.zip')
		await new Promise(resolve => setTimeout(resolve, 0))

		// 2) Enter key (direct form submit event) on paused form also creates paused task
		;(formPaused as any).dispatchEvent(new FakeEvent('submit', { bubbles: true }))
		assert.equal(createdPayloads.length, 2)
		assert.equal(createdPayloads[1].state, 'paused')

		// 3) Concurrent ordinary form still submits downloading task on primary submit
		;(formOrdinary as any).querySelector('.submit').click()
		assert.equal(createdPayloads.length, 3)
		assert.equal(createdPayloads[2].state, 'downloading')
		assert.equal(createdPayloads[2].url, 'https://example.com/2.zip')
		await new Promise(resolve => setTimeout(resolve, 0))

		// 4) Ordinary form's secondary Add paused button still creates paused without leaking into next primary submit
		;(formOrdinary as any).querySelector('.add-paused').click()
		assert.equal(createdPayloads.length, 4)
		assert.equal(createdPayloads[3].state, 'paused')
		await new Promise(resolve => setTimeout(resolve, 0))
		;(formOrdinary as any).querySelector('.submit').click()
		assert.equal(createdPayloads.length, 5)
		assert.equal(createdPayloads[4].state, 'downloading')

		// Storage showAddPaused remains untouched
		assert.equal(webextEnv.getStorage().showAddPaused, true)
	})

	it('keeps original batch positions for filename-template item numbers', async () => {
		const dom = buildCreateDocumentDom()
		const form = dom.form as any as InstanceType<typeof TaskFormElement>
		const submitted: any[] = []
		webextEnv.browser.runtime.sendMessage = async (msg: any) => {
			if (msg?.remoteProxyId === 'BackgroundRemote' && msg?.name === 'createTasks') {
				submitted.push(...msg.args[0])
				return msg.args[0].map((_: any, i: number) => ({ outcome: 'created', taskId: i + 1 }))
			}
			return undefined
		}
		form.init()
		await (form as any).submitData([
			{ url: 'https://example.com/a.zip' },
			{ url: 'https://example.com/a.zip#fragment' },
			{ url: 'https://example.com/c.zip' },
		], {})
		assert.deepEqual(submitted.map(v => v.inum), [1, 2, 3])
		assert.deepEqual(submitted.map(v => v.url), [
			'https://example.com/a.zip',
			'https://example.com/a.zip#fragment',
			'https://example.com/c.zip',
		])
	})

	it('retains original retry options when Download anyway also fails', async () => {
		const dom = buildCreateDocumentDom()
		const form = dom.form as any as InstanceType<typeof TaskFormElement>
		const acceptedUrl = 'https://example.com/accepted.zip'
		const duplicateUrl = 'https://example.com/duplicate.zip'
		const failedUrl = 'https://example.com/failed.zip'
		const submissions: any[][] = []
		webextEnv.browser.runtime.sendMessage = async (message: any) => {
			if (message?.remoteProxyId !== 'BackgroundRemote' || message.name !== 'createTasks')
				return origSendMessage(message)
			submissions.push(message.args)
			if (message.args[2]?.overrideDuplicates) {
				return [{ outcome: 'failed', error: 'Override initialization failed' }]
			}
			return submissions.length === 1 ? [
				{ outcome: 'created', taskId: 10 },
				{ outcome: 'duplicate', reasons: [] },
				{ outcome: 'failed', error: 'Task initialization failed' },
			] : [{ outcome: 'created', taskId: 11 }]
		}
		form.init()
		form.getIgnoreHistory = () => true
		form.setSubmissionMode('paused')
		dom.form.querySelector('[data-key="url"]')!.disabled = true
		dom.form.querySelector('[data-key="filenameTemplate"]')!.value = 'reports'
		form.getDataList = () => [
			{ url: acceptedUrl, removeSourceDownloadId: 501 },
			{ url: duplicateUrl, removeSourceDownloadId: 502 },
			{ url: failedUrl, removeSourceDownloadId: 503 },
		]

		dom.form.querySelector('.submit')!.click()
		dom.form.querySelector('.submit')!.click()
		await new Promise(resolve => setTimeout(resolve, 0))
		assert.equal(submissions.length, 1)
		assert.equal(recorded.windowsRemoveCalls.length, 0)
		assert.equal(dom.form.querySelector('.submission-failures')!.hidden, false)
		const errors = dom.form.querySelector('.submission-errors')!
		assert.deepEqual(errors.children.map(item => item.textContent), [`${failedUrl} — Task initialization failed`])

		const skippedRow = dom.form.querySelector('.submission-duplicates')!.children[0]
		skippedRow.children[1].click()
		await new Promise(resolve => setTimeout(resolve, 0))
		assert.deepEqual(submissions[1][2], { overrideDuplicates: true })
		assert.deepEqual(errors.children.map(item => item.textContent), [
			`${failedUrl} — Task initialization failed`,
			`${duplicateUrl} — Override initialization failed`,
		])

		dom.form.querySelector('.retry-failed')!.click()
		await new Promise(resolve => setTimeout(resolve, 0))
		assert.equal(submissions.length, 4)
		const [tasks, sourceDownloadIds, admissionOptions] = submissions[2]
		assert.deepEqual(tasks.map(({ url, state, inum, filenameTemplate }: any) =>
			({ url, state, inum, filenameTemplate })), [{
			url: failedUrl, state: 'paused', inum: 3, filenameTemplate: 'reports/',
		}])
		assert.deepEqual(sourceDownloadIds, [503])
		assert.deepEqual(admissionOptions, { ignoreHistory: true })
		assert.equal(submissions[3][0][0].url, duplicateUrl)
		assert.deepEqual(submissions[3][2], { ignoreHistory: true })
		assert.equal(dom.form.querySelector('.submission-failures')!.hidden, true)
		assert.equal(recorded.windowsRemoveCalls.length, 1)
	})

	it('Download anyway submits only that entry with override and keeps it visible while it is still a duplicate', async () => {
		const dom = buildCreateDocumentDom()
		const form = dom.form as any as InstanceType<typeof TaskFormElement>
		const duplicateUrl = 'https://example.com/again.zip'
		const submissions: any[][] = []
		webextEnv.browser.runtime.sendMessage = async (message: any) => {
			if (message?.remoteProxyId !== 'BackgroundRemote' || message.name !== 'createTasks')
				return origSendMessage(message)
			submissions.push(message.args)
			return submissions.length === 1
				? [{ outcome: 'duplicate', reasons: [{ kind: 'task', state: 'paused' }] }]
				: [{ outcome: 'duplicate', reasons: [{ kind: 'history', status: 'downloaded' }] }]
		}
		form.init()
		form.setSubmissionMode('paused')
		dom.form.querySelector('[data-key="url"]')!.disabled = true
		form.getDataList = () => [{ url: duplicateUrl }]

		dom.form.querySelector('.submit')!.click()
		await new Promise(resolve => setTimeout(resolve, 0))
		const rows = dom.form.querySelector('.submission-duplicates')!.children
		assert.equal(rows.length, 1)
		assert.match(rows[0].children[0].textContent, /Paused in the download list/)

		;(rows[0].children[1] as any).click()
		await new Promise(resolve => setTimeout(resolve, 0))
		assert.equal(submissions.length, 2)
		const [tasks, , options] = submissions[1]
		assert.equal(tasks.length, 1)
		assert.equal(tasks[0].url, duplicateUrl)
		assert.equal(tasks[0].inum, 1)
		assert.deepEqual(options, { overrideDuplicates: true })
		const remaining = dom.form.querySelector('.submission-duplicates')!.children
		assert.equal(remaining.length, 1)
		assert.match(remaining[0].children[0].textContent, /Download history: Downloaded/)
	})

	it('Download anyway clears the entry once that entry is created', async () => {
		const dom = buildCreateDocumentDom()
		const form = dom.form as any as InstanceType<typeof TaskFormElement>
		const duplicateUrl = 'https://example.com/clears.zip'
		webextEnv.browser.runtime.sendMessage = async (message: any) => {
			if (message?.remoteProxyId !== 'BackgroundRemote' || message.name !== 'createTasks')
				return origSendMessage(message)
			return message.args[2]?.overrideDuplicates
				? [{ outcome: 'created', taskId: 21 }]
				: [{ outcome: 'duplicate', reasons: [{ kind: 'in-flight' }] }]
		}
		form.init()
		form.setSubmissionMode('paused')
		dom.form.querySelector('[data-key="url"]')!.disabled = true
		form.getDataList = () => [{ url: duplicateUrl }]

		dom.form.querySelector('.submit')!.click()
		await new Promise(resolve => setTimeout(resolve, 0))
		;(dom.form.querySelector('.submission-duplicates')!.children[0].children[1] as any).click()
		await new Promise(resolve => setTimeout(resolve, 0))
		assert.equal(dom.form.querySelector('.submission-duplicates')!.children.length, 0)
		assert.equal(dom.form.querySelector('.submission-errors')!.children.length, 0)
	})

	it('sends Firefox download IDs with manual imports when removal is selected', async () => {
		await webextEnv.setStorage({ removeAfterImport: true })
		webextEnv.browser.downloads.search = async () => [
			{ id: 501, url: 'https://example.com/accepted.zip', filename: '/downloads/accepted.zip', state: 'complete' },
			{ id: 502, url: 'https://example.com/duplicate.zip', filename: '/downloads/duplicate.zip', state: 'complete' },
			{ id: 503, url: 'https://example.com/failed.zip', filename: '/downloads/failed.zip', state: 'complete' },
		] as any
		const dom = buildCreateDocumentDom()
		activeDocument = dom.root
		await initCreateDialog('moz-extension://id/dialog/create.html?convert=1')
		await new Promise(r => setTimeout(r, 10))
		dom.convProvider.querySelector('.convert-show-completed')!.checked = true
		await dom.convProvider.update(NaN)
		for (const item of dom.convProvider.querySelectorAll('.url-list-item') as any[])
			item.checked = true
		const submissions: any[][] = []
		webextEnv.browser.runtime.sendMessage = async (msg: any) => {
			if (msg?.remoteProxyId === 'BackgroundRemote' && msg?.name === 'createTasks') {
				submissions.push(msg.args)
				return msg.args[0].map((_: any, i: number) => ({ outcome: 'created', taskId: i + 1 }))
			}
			return origSendMessage(msg)
		}
		dom.form.querySelector('.submit')!.click()
		const [tasks, sourceDownloadIds] = submissions[0]
		assert.deepEqual(tasks.map((task: { url: string }) => task.url), [
			'https://example.com/accepted.zip',
			'https://example.com/duplicate.zip',
			'https://example.com/failed.zip',
		])
		assert.deepEqual(sourceDownloadIds, [501, 502, 503])
		assert.ok(tasks.every((task: object) => !('removeSourceDownloadId' in task)))
		await new Promise(resolve => setTimeout(resolve, 0))

		dom.convProvider.querySelector('.convert-remove-after-import')!.checked = false
		dom.form.querySelector('.submit')!.click()
		assert.equal(submissions[1].length, 1)
		assert.deepEqual(recorded.cancelCalls, [])
		assert.deepEqual(recorded.eraseCalls, [])
	})

	it('handles selection review, empty lists, cancellation, and hidden showAddPaused without premature tasks (1.3)', async () => {
		await webextEnv.setStorage({ showAddPaused: false })
		const dom = buildCreateDocumentDom()
		activeDocument = dom.root

		const createdPayloads: any[] = []
		webextEnv.browser.runtime.sendMessage = async (msg: any) => {
			if (msg?.remoteProxyId === 'BackgroundRemote' && msg?.name === 'createTasks') {
				createdPayloads.push(...msg.args[0])
				return msg.args[0].map((_: any, i: number) => ({ outcome: 'created', taskId: i + 1 }))
			}
			return undefined
		}
		webextEnv.browser.tabs.query = async () => [
			{ id: 7, title: 'Page', url: 'https://source.example/list', lastAccessed: 500 },
		] as any
		webextEnv.browser.tabs.executeScript = async () => [[
			{ url: 'https://cdn.example/one.zip', text: 'One', isSelected: true },
			{ url: 'https://cdn.example/two.zip', text: 'Two' },
		]]

		await initCreateDialog('moz-extension://id/dialog/create.html?selectedLinks=1&mode=paused&sourceTabId=7')
		await new Promise(r => setTimeout(r, 15))

		// No task created before valid submission
		assert.equal(createdPayloads.length, 0)
		// Paused mode remains usable even with showAddPaused=false
		assert.equal((dom.form as any).getSubmissionMode(), 'paused')
		assert.equal(dom.form.querySelector('.add-paused')!.hidden, true)

		// Uncheck preselected item -> empty picked list creates no task and does not close window
		const items = dom.linkProvider.querySelectorAll('.url-list-item') as any[]
		assert.equal(items.length, 2)
		assert.equal(items[0].checked, true)
		assert.equal(items[1].checked, false)
		items[0].checked = false
		;(dom.form as any).querySelector('.submit').click()
		assert.equal(createdPayloads.length, 0)
		assert.equal(recorded.windowsRemoveCalls.length, 0)

		// Cancelling closes window without creating tasks
		;(dom.form as any).querySelector('.cancel').click()
		await new Promise(r => setTimeout(r, 5))
		assert.equal(createdPayloads.length, 0)
		assert.equal(recorded.windowsRemoveCalls.length, 1)

		// Re-selecting item 1 and submitting creates only picked link in paused state
		items[1].checked = true
		;(dom.form as any).querySelector('.submit').click()
		assert.equal(createdPayloads.length, 1)
		assert.equal(createdPayloads[0].url, 'https://cdn.example/two.zip')
		assert.equal(createdPayloads[0].referrer, 'https://source.example/list')
		assert.equal(createdPayloads[0].tabTitle, 'Page')
		assert.equal(createdPayloads[0].state, 'paused')
	})

	it('applies per-task presets, inserts %title placeholders, preserves %title in batch mode, and locks in readonly mode', async () => {
		await webextEnv.setStorage({ filenameTemplate: '*name*' })
		const dom = buildTaskFormDom()
		const form = dom as any as InstanceType<typeof TaskFormElement>
		form.init()

		const filenameInput = dom.querySelector('[data-key="filenameTemplate"]') as any
		const presetSelect = dom.querySelector('.filename-preset-select') as any
		const placeholderSelect = dom.querySelector('.filename-placeholder-select') as any

		// Applying a preset populates the per-task input without mutating global S.filenameTemplate
		presetSelect.value = 'titleFolder'
		presetSelect.dispatchEvent(new FakeEvent('change', { bubbles: true }))
		assert.equal(filenameInput.value, '%title/*name*')
		assert.equal(webextEnv.getStorage().filenameTemplate, '*name*')

		// Inserting a placeholder inserts into the per-task input and resets the picker
		filenameInput.value = ' - *name*'
		filenameInput.selectionStart = 0
		filenameInput.selectionEnd = 0
		placeholderSelect.value = '%title'
		placeholderSelect.dispatchEvent(new FakeEvent('change', { bubbles: true }))
		assert.equal(filenameInput.value, '%title - *name*')
		assert.equal(placeholderSelect.value, '')
		assert.equal(webextEnv.getStorage().filenameTemplate, '*name*')

		// Batch submission recognizes %title as a template token (does not append '/')
		const submittedPayloads: any[] = []
		webextEnv.browser.runtime.sendMessage = async (msg: any) => {
			if (msg?.remoteProxyId === 'BackgroundRemote' && msg?.name === 'createTasks') {
				submittedPayloads.push(...msg.args[0])
				return msg.args[0].map((_: any, i: number) => ({ outcome: 'created', taskId: i + 1 }))
			}
			return origSendMessage(msg)
		}
		form.getDataList = () => [
			{ url: 'https://example.com/1.zip', tabTitle: 'Batch' },
			{ url: 'https://example.com/2.zip', tabTitle: 'Batch' },
		]
		dom.dispatchEvent(new FakeEvent('submit', { bubbles: true }))
		await new Promise(r => setTimeout(r, 10))
		assert.equal(submittedPayloads.length, 2)
		assert.equal(submittedPayloads[0].filenameTemplate, '%title - *name*')
		assert.equal(submittedPayloads[1].filenameTemplate, '%title - *name*')

		// Readonly mode locks preset and placeholder insertion
		form.classList.add('readonly')
		filenameInput.readOnly = true
		presetSelect.value = 'hostFolder'
		presetSelect.dispatchEvent(new FakeEvent('change', { bubbles: true }))
		placeholderSelect.value = '%title'
		placeholderSelect.dispatchEvent(new FakeEvent('change', { bubbles: true }))
		assert.equal(filenameInput.value, '%title - *name*')
	})
})

describe('src/dialog/edit.ts Enter submission and focus behavior', () => {
	let origDocument: any
	let origHTMLElement: any
	let origHTMLFormElement: any
	let origHTMLTableRowElement: any
	let origCustomElements: any
	let origCustomEvent: any
	let origCSS: any
	let origLocation: any
	let origSendMessage: any
	let origConnect: any
	let initEditDialog!: typeof import('../../src/dialog/edit.js').initEditDialog

	before(async () => {
		const g = globalThis as any
		origDocument = g.document
		origHTMLElement = g.HTMLElement
		origHTMLFormElement = g.HTMLFormElement
		origHTMLTableRowElement = g.HTMLTableRowElement
		origCustomElements = g.customElements
		origCustomEvent = g.CustomEvent
		origCSS = g.CSS
		origLocation = g.location
		origSendMessage = webextEnv.browser.runtime.sendMessage
		origConnect = (webextEnv.browser.runtime as any).connect

		g.HTMLElement = FakeHTMLElement
		g.HTMLFormElement = FakeHTMLFormElement
		g.HTMLTableRowElement = FakeHTMLTableRowElement
		g.CustomEvent = FakeEvent
		g.CSS = { escape: (s: string) => s }
		g.customElements = {
			define(name: string, ctor: any, options?: { extends?: string }) {
				registry.set(name, { ctor, options })
			},
		}
		activeDocument = new FakeNode()
		g.document = {
			get body() { return activeDocument },
			activeElement: null,
			getElementById: (id: string) => activeDocument.querySelector(`#${id}`),
			querySelector: (sel: string) => activeDocument.querySelector(sel),
			querySelectorAll: (sel: string) => activeDocument.querySelectorAll(sel),
			createElement: (tag: string) => makeElement(tag),
			importNode: (node: FakeNode) => node.cloneDeep(),
			addEventListener: (type: string, fn: (e: any) => void) => {
				const arr = docListeners.get(type) || []
				arr.push(fn)
				docListeners.set(type, arr)
			},
			removeEventListener: (type: string, fn: (e: any) => void) => {
				const arr = docListeners.get(type)
				if (!arr) return
				const idx = arr.indexOf(fn)
				if (idx !== -1) arr.splice(idx, 1)
			},
			dispatchEvent: (event: any) => {
				if (!event.target) event.target = activeDocument
				for (const fn of [...(docListeners.get(event.type) || [])]) fn(event)
				return !event.defaultPrevented
			},
		}

		await import('../../src/dialog/task-form.js')
		const editMod = await import('../../src/dialog/edit.js')
		initEditDialog = editMod.initEditDialog
	})

	after(() => {
		const g = globalThis as any
		g.document = origDocument
		g.HTMLElement = origHTMLElement
		g.HTMLFormElement = origHTMLFormElement
		g.HTMLTableRowElement = origHTMLTableRowElement
		g.customElements = origCustomElements
		g.CustomEvent = origCustomEvent
		g.CSS = origCSS
		g.location = origLocation
		webextEnv.browser.runtime.sendMessage = origSendMessage
	})

	afterEach(() => {
		docListeners.clear()
		;(globalThis as any).document.activeElement = null
		;(globalThis as any).location = origLocation
		;(globalThis as any).localStorage.removeItem('filenamePreset./dialog/edit.html')
		webextEnv.browser.runtime.sendMessage = origSendMessage
		;(webextEnv.browser.runtime as any).connect = origConnect
	})

	it('focuses submit button on open and submits via Enter from body or select, while sparing Cancel and readonly', async () => {
		const root = makeElement('body')
		const form = buildTaskFormDom()
		root.appendChild(form)
		activeDocument = root
		;(globalThis as any).location = new URL('moz-extension://id/dialog/edit.html')

		const createdPayloads: any[] = []
		webextEnv.browser.runtime.sendMessage = async (msg: any) => {
			if (msg?.remoteProxyId === 'BackgroundRemote' && msg?.name === 'createTasks') {
				createdPayloads.push(...msg.args[0])
				return msg.args[0].map((_: any, i: number) => ({ outcome: 'created', taskId: i + 1 }))
			}
			return origSendMessage(msg)
		}

		const { cleanup } = await initEditDialog('moz-extension://id/dialog/edit.html?url=https%3A%2F%2Fexample.com%2Fapp.zip')
		try {
			const submitBtn = form.querySelector('.submit')!
			const cancelBtn = form.querySelector('.cancel')!
			const presetSelect = form.querySelector('.filename-preset-select')!
			assert.equal((globalThis as any).document.activeElement, submitBtn)

			// Enter on body triggers submit
			;(globalThis as any).document.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', bubbles: true }))
			await new Promise(r => setTimeout(r, 10))
			assert.equal(createdPayloads.length, 1)

			// Enter on preset <select> triggers submit
			presetSelect.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', bubbles: true }))
			await new Promise(r => setTimeout(r, 10))
			assert.equal(createdPayloads.length, 2)

			// Enter during IME composition or on Cancel button does NOT trigger submit
			presetSelect.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
			cancelBtn.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', bubbles: true }))
			await new Promise(r => setTimeout(r, 10))
			assert.equal(createdPayloads.length, 2)

			// Readonly mode does NOT submit on Enter
			form.classList.add('readonly')
			;(globalThis as any).document.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', bubbles: true }))
			await new Promise(r => setTimeout(r, 10))
			assert.equal(createdPayloads.length, 2)
		} finally {
			cleanup()
		}
	})

	it('defaults to the highest-scoring suggestion, supports human override, and keeps preset memory', async () => {
		await webextEnv.setStorage({ filenameTemplate: '*name*', filenameMissingTitleMode: 'strip' })
		const ls = (globalThis as any).localStorage
		ls.setItem('filenamePreset./dialog/edit.html', 'hostFolder')

		// 1) Monitor prompt with low-entropy filename + descriptive tabTitle:
		//    Top 5 suggestion (%title - *name*) wins even though hostFolder was remembered,
		//    and Monitor's prefilled name remains visible in .original-filename-label.
		const root1 = makeElement('body')
		const form1 = buildTaskFormDom()
		root1.appendChild(form1)
		activeDocument = root1
		;(globalThis as any).location = new URL('moz-extension://id/dialog/edit.html')
		;(webextEnv.browser.runtime as any).connect = () => ({ postMessage: () => { } })

		const { cleanup: cleanup1 } = await initEditDialog(
			'moz-extension://id/dialog/edit.html?portName=m1&url=https%3A%2F%2Fcdn.example.com%2Fdownload%3Fid%3D99&tabTitle=Release%20Notes&substituteFilename=download.zip&filenameTemplate=download.zip'
		)
		try {
			const filenameInput = form1.querySelector('[data-key="filenameTemplate"]')!
			const suggestionSelect = form1.querySelector('.filename-suggestion-select')!
			const presetSelect = form1.querySelector('.filename-preset-select')!
			const origLabel = form1.querySelector('.original-filename-label')!
			const origVal = form1.querySelector('.original-filename')!

			assert.equal(filenameInput.value, '%title - *name*')
			assert.equal(presetSelect.value, 'titlePrefix')
			assert.equal(suggestionSelect.value, '%title - *name*')
			assert.equal(origLabel.hidden, false)
			assert.equal(origVal.textContent, 'download.zip')
			// Global setting was not mutated and remembered preset was not wiped by auto-default
			assert.equal(webextEnv.getStorage().filenameTemplate, '*name*')
			assert.equal(ls.getItem('filenamePreset./dialog/edit.html'), 'hostFolder')

			// Human override via suggestion combo updates input and preset selector
			suggestionSelect.value = '%title/*name*'
			suggestionSelect.dispatchEvent(new FakeEvent('change', { bubbles: true }))
			assert.equal(filenameInput.value, '%title/*name*')
			assert.equal(presetSelect.value, 'titleFolder')
			assert.equal(ls.getItem('filenamePreset./dialog/edit.html'), 'titleFolder')

			// Selecting neutral "Apply preset..." clears remembered preset
			presetSelect.value = ''
			presetSelect.dispatchEvent(new FakeEvent('change', { bubbles: true }))
			assert.equal(ls.getItem('filenamePreset./dialog/edit.html'), null)

			// Re-selecting a preset remembers it; typing custom value clears memory
			presetSelect.value = 'dateFolder'
			presetSelect.dispatchEvent(new FakeEvent('change', { bubbles: true }))
			assert.equal(ls.getItem('filenamePreset./dialog/edit.html'), 'dateFolder')
			filenameInput.value = 'custom-name.zip'
			filenameInput.dispatchEvent(new FakeEvent('input', { bubbles: true }))
			assert.equal(presetSelect.value, '')
			assert.equal(suggestionSelect.value, '')
			assert.equal(ls.getItem('filenamePreset./dialog/edit.html'), null)
		} finally {
			cleanup1()
		}

	})

	it('loads the existing task and stored filename settings when edit context initialization fails', async () => {
		const root = makeElement('body')
		const form = buildTaskFormDom()
		root.appendChild(form)
		activeDocument = root
		;(globalThis as any).location = new URL('moz-extension://id/dialog/edit.html')
		const previousDetection = webextEnv.getStorage().legacyFilenameDetectURLEncoded
		await webextEnv.setStorage({ legacyFilenameDetectURLEncoded: false })
		const requests: string[] = []
		webextEnv.browser.runtime.sendMessage = async (msg: any) => {
			if (msg?.name === 'getEditDialogInitData') {
				requests.push(msg.name)
				throw new Error('Edit context unavailable')
			}
			if (msg?.remoteProxyId === 'BackgroundRemote' && msg?.name === 'getTaskData') {
				requests.push(msg.name)
				assert.deepEqual(msg.args, [7])
				return {
					id: 7,
					type: 'MultithreadedTask',
					state: 'paused',
					url: 'https://cdn.example.com/Annual%20Budget.pdf',
					tabTitle: 'Release Notes',
					filenameTemplate: 'kept-custom.zip',
					creationDate: new Date(2026, 11, 7),
					inum: 1,
					maxThreads: 4,
					minChunkSize: 1024,
					maxRetries: 5,
				}
			}
			return origSendMessage(msg)
		}
		const { cleanup } = await initEditDialog('moz-extension://id/dialog/edit.html?id=7')
		try {
			assert.deepEqual(requests, ['getEditDialogInitData', 'getTaskData'])
			assert.equal(form.hidden, false)
			assert.equal(form.querySelector('.submit')!.disabled, false)
			assert.equal(form.querySelector('[data-key="url"]')!.value, 'https://cdn.example.com/Annual%20Budget.pdf')
			const options = form.querySelector('.filename-suggestion-select')!.children
			assert.equal(options.find(option => option.value === '*name*')?.textContent, 'Annual_20Budget.pdf')
			assert.equal(form.querySelector('[data-key="filenameTemplate"]')!.value, 'kept-custom.zip')
		} finally {
			cleanup()
			if (previousDetection === undefined) {
				await webextEnv.browser.storage.local.remove('legacyFilenameDetectURLEncoded')
			} else {
				await webextEnv.setStorage({ legacyFilenameDetectURLEncoded: previousDetection })
			}
		}
	})

	it('gates Enter and submit readiness while initialization is pending, preventing focus jump to maxThreads or url, and uses single getEditDialogInitData RPC', async () => {
		const root = makeElement('body')
		const form = buildTaskFormDom()
		root.appendChild(form)
		activeDocument = root
		;(globalThis as any).location = new URL('moz-extension://id/dialog/edit.html')

		const submitBtn = form.querySelector('.submit')!
		const maxThreadsInput = form.querySelector('[data-key="maxThreads"]')!
		const createdPayloads: any[] = []
		let storageGets = 0
		let platformInfoCalls = 0
		const origStorageGet = webextEnv.browser.storage.local.get
		const origGetPlatformInfo = webextEnv.browser.runtime.getPlatformInfo
		webextEnv.browser.storage.local.get = async (...args: any[]) => {
			storageGets++
			return (origStorageGet as any)(...args)
		}
		webextEnv.browser.runtime.getPlatformInfo = async () => {
			platformInfoCalls++
			return await origGetPlatformInfo()
		}

		let resolveInit!: (val: any) => void
		webextEnv.browser.runtime.sendMessage = async (msg: any) => {
			if (msg?.remoteProxyId === 'BackgroundRemote' && msg?.name === 'getEditDialogInitData') {
				return await new Promise(resolve => { resolveInit = resolve })
			}
			if (msg?.remoteProxyId === 'BackgroundRemote' && msg?.name === 'createTasks') {
				createdPayloads.push(...msg.args[0])
				return msg.args[0].map((_: any, i: number) => ({ outcome: 'created', taskId: i + 1 }))
			}
			return origSendMessage(msg)
		}

		try {
			const initPromise = initEditDialog('moz-extension://id/dialog/edit.html?url=https%3A%2F%2Fexample.com%2Ffast.zip')
			// While init is pending, form is hidden via .initializing, submit is disabled, and early Enter is ignored
			assert.equal(form.classList.contains('initializing'), true)
			assert.equal(form.hidden, true)
			assert.equal(submitBtn.disabled, true)
			assert.equal(maxThreadsInput.value, '')

			;(globalThis as any).document.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', bubbles: true }))
			submitBtn.click()
			assert.equal(createdPayloads.length, 0)
			assert.notEqual((globalThis as any).document.activeElement, maxThreadsInput)

			resolveInit({
				taskData: undefined,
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
			})

			const { cleanup } = await initPromise
			try {
				assert.equal(storageGets, 0)
				assert.equal(platformInfoCalls, 0)
				assert.equal(form.classList.contains('initializing'), false)
				assert.equal(form.hidden, false)
				assert.equal(submitBtn.disabled, false)
				assert.equal(maxThreadsInput.value, '4')
				assert.equal((globalThis as any).document.activeElement, submitBtn)

				;(globalThis as any).document.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', bubbles: true }))
				await new Promise(r => setTimeout(r, 10))
				assert.equal(createdPayloads.length, 1)
				assert.equal(createdPayloads[0].maxThreads, '4')
			} finally {
				cleanup()
			}
		} finally {
			webextEnv.browser.storage.local.get = origStorageGet
			webextEnv.browser.runtime.getPlatformInfo = origGetPlatformInfo
		}
	})

	it('keeps the Edit form unready when both task initialization requests fail', async () => {
		const form = buildTaskFormDom()
		const root = makeElement('body')
		const failure = makeElement('div')
		failure.id = 'edit-init-failure'
		failure.hidden = true
		const dismiss = makeElement('button')
		dismiss.type = 'button'
		failure.appendChild(dismiss)
		root.appendChild(form)
		root.appendChild(failure)
		activeDocument = root
		;(globalThis as any).location = new URL('moz-extension://id/dialog/edit.html')

		const initializeCalls: string[] = []
		webextEnv.resetRecorded()
		webextEnv.browser.runtime.sendMessage = async msg => {
			if (msg.name === 'getEditDialogInitData' || msg.name === 'getTaskData') {
				initializeCalls.push(msg.name)
				throw new Error('Task data unavailable')
			}
			return origSendMessage(msg)
		}

		const { cleanup } = await initEditDialog('moz-extension://id/dialog/edit.html?id=7')
		try {
			assert.deepEqual(initializeCalls, ['getEditDialogInitData', 'getTaskData'])
			assert.equal(form.hidden, true)
			assert.equal(form.querySelector('.submit')!.disabled, true)
			assert.equal(failure.hidden, false)
			assert.equal((globalThis as any).document.activeElement, dismiss)
			dismiss.click()
			await new Promise(resolve => setTimeout(resolve, 0))
			assert.equal(recorded.windowsRemoveCalls.length, 1)
		} finally {
			cleanup()
		}
	})
})
