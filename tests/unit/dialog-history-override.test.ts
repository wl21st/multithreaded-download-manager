import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv } from '../helpers/webext-env.js'
import { M } from '../../src/util/webext/i18n.js'

class FakeClassList {
	private set = new Set<string>()
	add(...tokens: string[]) { for (const t of tokens) this.set.add(t) }
	remove(...tokens: string[]) { for (const t of tokens) this.set.delete(t) }
	toggle(token: string, force?: boolean) {
		const next = force === undefined ? !this.set.has(token) : Boolean(force)
		if (next) this.set.add(token)
		else this.set.delete(token)
		return next
	}
	contains(token: string) { return this.set.has(token) }
}

class FakeNode {
	tagName = 'DIV'
	id = ''
	hidden = false
	disabled = false
	readOnly = false
	checked = false
	value = ''
	type = ''
	textContent = ''
	dataset: Record<string, string> = {}
	classList = new FakeClassList()
	children: FakeNode[] = []
	parentNode: FakeNode | null = null
	parentElement: FakeNode | null = null
	attributes = new Map<string, string>()
	private listeners = new Map<string, ((e?: any) => any)[]>()

	get previousElementSibling(): FakeNode | null {
		if (!this.parentElement) return null
		const idx = this.parentElement.children.indexOf(this)
		return idx > 0 ? this.parentElement.children[idx - 1] : null
	}
	appendChild<T extends FakeNode>(child: T): T {
		child.parentNode = this
		child.parentElement = this
		this.children.push(child)
		return child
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
	setAttribute(name: string, value: string) {
		this.attributes.set(name, value)
		if (name === 'id') this.id = value
		if (name === 'class') for (const c of value.split(/\s+/).filter(Boolean)) this.classList.add(c)
		if (name.startsWith('data-')) {
			const key = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
			this.dataset[key] = value
		}
	}
	removeAttribute(name: string) { this.attributes.delete(name) }
	hasAttribute(name: string) { return this.attributes.has(name) }
	getAttribute(name: string) { return this.attributes.get(name) ?? null }
	addEventListener(type: string, fn: (e?: any) => any) {
		const list = this.listeners.get(type) ?? []
		list.push(fn)
		this.listeners.set(type, list)
	}
	async dispatch(type: string, event: any = {}) {
		event.preventDefault ??= () => { event.defaultPrevented = true }
		event.target ??= this
		for (const fn of this.listeners.get(type) ?? []) {
			await fn(event)
		}
	}
	matchesSingle(sel: string): boolean {
		if (sel.startsWith('#')) return this.id === sel.slice(1)
		if (sel.startsWith('.')) return this.classList.contains(sel.slice(1))
		const attr = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(sel)
		if (attr) {
			if (!this.hasAttribute(attr[1])) return false
			return attr[2] === undefined ? true : this.getAttribute(attr[1]) === attr[2]
		}
		return this.tagName.toLowerCase() === sel.toLowerCase()
	}
	matchesSelector(sel: string): boolean {
		const parts = sel.trim().split(/\s+/)
		if (!this.matchesSingle(parts[parts.length - 1])) return false
		let cur = this.parentElement
		for (let i = parts.length - 2; i >= 0; i--) {
			while (cur && !cur.matchesSingle(parts[i])) cur = cur.parentElement
			if (!cur) return false
			cur = cur.parentElement
		}
		return true
	}
	querySelectorAll(sel: string): FakeNode[] {
		const out: FakeNode[] = []
		const walk = (n: FakeNode) => {
			for (const c of n.children) {
				if (c.matchesSelector(sel)) out.push(c)
				walk(c)
			}
		}
		walk(this)
		return out
	}
	querySelector(sel: string): FakeNode | null {
		return this.querySelectorAll(sel)[0] ?? null
	}
	getElementsByClassName(cls: string): FakeNode[] {
		return this.querySelectorAll(`.${cls}`)
	}
	closest(sel: string): FakeNode | null {
		let cur: FakeNode | null = this
		while (cur) {
			if (cur.matchesSelector(sel)) return cur
			cur = cur.parentElement
		}
		return null
	}
	focus() { }
	checkValidity() { return true }
}

class FakeFormElement extends FakeNode {
	tagName = 'FORM'
}

describe('TaskFormElement non-persistent ignoreHistory checkbox', () => {
	let origDocument: any
	let origHTMLElement: any
	let origHTMLFormElement: any
	let origCustomElements: any
	let origSendMessage: any
	let origLocalStorage: any
	let TaskFormElement!: typeof import('../../src/dialog/task-form.js').TaskFormElement
	let initEditDialog!: typeof import('../../src/dialog/edit.js').initEditDialog
	let populateExistingTaskForm!: typeof import('../../src/dialog/edit.js').populateExistingTaskForm
	let localStorageMap = new Map<string, string>()

	before(async () => {
		const g = globalThis as any
		origDocument = g.document
		origHTMLElement = g.HTMLElement
		origHTMLFormElement = g.HTMLFormElement
		origCustomElements = g.customElements
		origSendMessage = webextEnv.browser.runtime.sendMessage
		origLocalStorage = g.localStorage

		g.HTMLElement = FakeNode
		g.HTMLFormElement = FakeFormElement
		g.customElements = { define: () => { } }
		g.localStorage = {
			getItem: (k: string) => localStorageMap.get(k) ?? null,
			setItem: (k: string, v: string) => { localStorageMap.set(k, String(v)) },
			removeItem: (k: string) => { localStorageMap.delete(k) },
		}
		g.document = {
			body: new FakeNode(),
			querySelector: () => null,
			querySelectorAll: () => [],
			getElementById: () => null,
			createElement: (tag: string) => {
				const el = new FakeNode()
				el.tagName = tag.toUpperCase()
				return el
			},
			addEventListener: () => { },
			removeEventListener: () => { },
		}

		const tfMod = await import('../../src/dialog/task-form.js')
		TaskFormElement = tfMod.TaskFormElement
		const editMod = await import('../../src/dialog/edit.js')
		initEditDialog = editMod.initEditDialog
		populateExistingTaskForm = editMod.populateExistingTaskForm
	})

	after(() => {
		const g = globalThis as any
		g.document = origDocument
		g.HTMLElement = origHTMLElement
		g.HTMLFormElement = origHTMLFormElement
		g.customElements = origCustomElements
		g.localStorage = origLocalStorage
		webextEnv.browser.runtime.sendMessage = origSendMessage
	})

	function buildForm() {
		const form = new (TaskFormElement as any)() as InstanceType<typeof TaskFormElement> & FakeFormElement
		form.classList.add('task-form')
		const add = (cls: string, tag = 'div', attrs: Record<string, string> = {}, parent: FakeNode = form) => {
			const el = new FakeNode()
			el.tagName = tag.toUpperCase()
			if (cls) el.setAttribute('class', cls)
			for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
			parent.appendChild(el)
			return el
		}
		const url = add('', 'input', { 'data-key': 'url' })
		add('', 'input', { 'data-key': 'referrer' })
		add('', 'input', { 'data-key': 'filenameTemplate' })
		add('', 'input', { 'data-key': 'checksum' })
		add('filename-suggestions-label', 'label')
		add('filename-suggestion-select', 'select')
		const tools = add('filename-template-tools', 'div')
		add('filename-preset-select', 'select', {}, tools)
		add('filename-placeholder-select', 'select', {}, tools)
		const net = add('network-options', 'details')
		for (const k of ['maxThreads', 'minChunkSize', 'maxRetries']) {
			add('', 'input', { 'data-key': k }, net)
		}
		const cb = add('', 'input', { type: 'checkbox', 'data-ignore-history': '' })
		const failures = add('submission-failures', 'div')
		failures.hidden = true
		add('submission-errors', 'ul', {}, failures)
		add('submission-duplicates', 'ul', {}, failures)
		add('retry-failed', 'button', {}, failures)
		const fileSizeSpan = add('file-size-span', 'span')
		add('file-size-value', 'span', {}, fileSizeSpan)
		add('file-size-label', 'label').hidden = true
		add('destination-label', 'label').hidden = true
		const origLabel = add('original-filename-label', 'label')
		origLabel.hidden = true
		add('original-filename', 'span', {}, origLabel)
		add('save-recovery', 'p').hidden = true
		add('copy-address', 'button')
		add('cancel', 'button')
		add('add-paused', 'button')
		add('submit', 'button')
		return { form, url, checkbox: cb }
	}

	it('defaults unchecked, forwards ignoreHistory only when checked, never persists, and resets on reopen', async () => {
		localStorageMap.clear()
		const sentCreateCalls: any[] = []
		webextEnv.browser.runtime.sendMessage = async (msg: any) => {
			if (msg?.name === 'createTasks') {
				sentCreateCalls.push(msg.args)
				return [{ outcome: 'created', taskId: 1 }]
			}
			return undefined
		}

		const { form, url, checkbox } = buildForm()
		checkbox.checked = true // pre-polluted before init
		form.init({ os: 'mac', showAddPaused: false, onClose: () => { } })
		assert.equal(checkbox.checked, false)
		assert.equal(form.getIgnoreHistory(), false)

		url.value = 'https://example.com/a.zip'
		form.getDataList = () => [{ url: url.value }]

		// Unchecked submit sends no ignoreHistory option
		await form.dispatch('submit')
		assert.equal(sentCreateCalls.length, 1)
		assert.equal(sentCreateCalls[0].length, 1)

		// Checked submit forwards { ignoreHistory: true }
		checkbox.checked = true
		assert.equal(form.getIgnoreHistory(), true)
		await form.dispatch('submit')
		assert.equal(sentCreateCalls.length, 2)
		assert.deepEqual(sentCreateCalls[1][2], { ignoreHistory: true })
		assert.equal(localStorageMap.size, 0)

		// Reopen/reset clears checkbox
		form.resetForTaskLoad()
		assert.equal(checkbox.checked, false)
		assert.equal(form.getIgnoreHistory(), false)

		// Editing an existing task never sends ignoreHistory
		checkbox.checked = true
		form.classList.add('editing')
		assert.equal(form.getIgnoreHistory(), false)
	})

	it('pre-arms ignoreHistory checkbox in edit.ts only when ignoreHistory=1 query param is present', async () => {
		const g = globalThis as any
		const { form, checkbox } = buildForm()
		g.document.querySelector = (sel: string) => sel === '.task-form' ? form : null

		webextEnv.browser.runtime.sendMessage = async (msg: any) => {
			if (msg?.name === 'getEditDialogInitData') {
				return {
					settings: {
						showAddPaused: false,
						filenameTemplate: '*name*',
						filenameMissingTitleMode: 'strip',
						legacyFilenameDetectURLEncoded: false,
						legacyFilenameDetectNonStandardURLEncoded: false,
						legacyFilenameEncoding: '',
						maxThreads: 4,
						minChunkSize: 1024,
						maxRetries: 5,
						rememberLastNetworkOptions: false,
					},
					os: 'mac',
					fallbackEncoding: 'UTF-8',
				}
			}
			return undefined
		}

		await initEditDialog('moz-extension://id/dialog/edit.html?url=https%3A%2F%2Fexample.com%2Fa.zip&ignoreHistory=1')
		assert.equal(checkbox.checked, true)

		await initEditDialog('moz-extension://id/dialog/edit.html?url=https%3A%2F%2Fexample.com%2Fa.zip')
		assert.equal(checkbox.checked, false)
	})

	function populateEditForm(form: InstanceType<typeof TaskFormElement> & FakeFormElement) {
		populateExistingTaskForm(
			form,
			7,
			{
				type: 'MultithreadedTask',
				url: 'https://example.com/orig.zip',
				filenameTemplate: '*name*',
				state: 'paused',
				creationDate: new Date(),
				inum: 1,
			},
			{
				settings: {
					showAddPaused: false,
					filenameTemplate: '*name*',
					filenameMissingTitleMode: 'strip',
					legacyFilenameDetectURLEncoded: false,
					legacyFilenameDetectNonStandardURLEncoded: false,
					legacyFilenameEncoding: '',
					maxThreads: 4,
					minChunkSize: 1024,
					maxRetries: 5,
					rememberLastNetworkOptions: false,
					monitorDownloadShowBuiltinActions: false,
				},
				os: 'mac',
				fallbackEncoding: 'UTF-8',
			},
			() => { },
		)
	}

	it('keeps the edit dialog open with an inline error when editTaskData rejects a duplicate URL', async () => {
		let closed = 0
		const { form, url } = buildForm()
		form.init({ os: 'mac', showAddPaused: false, onClose: () => { closed++ } })

		let nextOutcome: 'duplicate' | 'updated' = 'duplicate'
		const editOptions: unknown[] = []
		webextEnv.browser.runtime.sendMessage = async (msg: any) => {
			if (msg?.name === 'editTaskData') {
				editOptions.push(msg.args[2])
				return nextOutcome === 'duplicate'
					? { outcome: 'duplicate', reasons: [{ kind: 'task', state: 'paused' }] }
					: { outcome: nextOutcome }
			}
			return undefined
		}

		populateEditForm(form)

		url.value = 'https://example.com/already-exists.zip'
		await form.dispatch('submit')
		assert.equal(closed, 0)
		assert.equal(form.querySelector<HTMLElement>('.submission-failures')!.hidden, false)
		assert.equal(form.querySelector('.submission-errors')!.children.length, 0)
		assert.equal(form.querySelector('.submission-duplicates')!.children.length, 1)
		assert.equal(editOptions.length, 1)

		nextOutcome = 'updated'
		const duplicateRow = form.querySelector<HTMLElement>('.submission-duplicates')!.children[0]
		await (duplicateRow.children[1] as unknown as { dispatch(type: string): Promise<void> }).dispatch('click')
		await new Promise(resolve => setTimeout(resolve, 0))
		assert.deepEqual(editOptions, [undefined, { overrideDuplicates: true }])
		assert.equal(closed, 1)
		assert.equal(form.querySelector<HTMLElement>('.submission-failures')!.hidden, true)
	})

	it('keeps a declined duplicate edit open with its pending URL and only an Apply anyway action', async () => {
		let closed = 0
		const { form, url } = buildForm()
		form.init({ os: 'mac', showAddPaused: false, onClose: () => { closed++ } })

		const editOptions: unknown[] = []
		webextEnv.browser.runtime.sendMessage = async (msg: any) => {
			if (msg?.name === 'editTaskData') {
				editOptions.push(msg.args[2])
				return { outcome: 'duplicate', reasons: [{ kind: 'task', state: 'paused' }] }
			}
			return undefined
		}
		populateEditForm(form)

		url.value = 'https://example.com/already-exists.zip'
		await form.dispatch('submit')

		assert.equal(closed, 0)
		assert.equal(url.value, 'https://example.com/already-exists.zip')
		assert.equal(form.querySelector<HTMLElement>('.submission-failures')!.hidden, false)
		const rows = form.querySelector<HTMLElement>('.submission-duplicates')!.children
		assert.equal(rows.length, 1)
		const action = rows[0].children[1]
		assert.equal(action.textContent, M('duplicateApplyAnyway'))
		assert.notEqual(action.textContent, M('duplicateDownloadAnyway'))
		assert.equal(form.querySelector<HTMLElement>('.retry-failed')!.hidden, true)
		assert.deepEqual(editOptions, [undefined])
	})
})
