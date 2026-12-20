import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { changePanelFilterHistory } from '../../src/background/panel-filter-history.js'
import { registerRemoteHandler } from '../../src/util/webext/remote.js'
import { webextEnv } from '../helpers/webext-env.js'
import { PANEL_FILTER_HISTORY_KEY } from '../../src/panel/panel-filter.js'
import {
	createPanelFilterController,
	PanelFilterController,
	PanelFilterElements,
} from '../../src/panel/panel-filter-ui.js'

class FakeClassList {
	private set = new Set<string>()
	add(...tokens: string[]) { for (const t of tokens) this.set.add(t) }
	remove(...tokens: string[]) { for (const t of tokens) this.set.delete(t) }
	contains(token: string) { return this.set.has(token) }
	toggle(token: string, enabled: boolean) {
		if (enabled) this.add(token)
		else this.remove(token)
	}
}

class FakeEvent {
	defaultPrevented = false
	propagationStopped = false
	key: string
	target: any
	relatedTarget: FakeEl | null
	isComposing: boolean
	constructor(public type: string, init: { key?: string; target?: any; relatedTarget?: FakeEl | null; isComposing?: boolean } = {}) {
		this.key = init.key ?? ''
		this.target = init.target ?? null
		this.relatedTarget = init.relatedTarget ?? null
		this.isComposing = init.isComposing ?? false
	}
	preventDefault() { this.defaultPrevented = true }
	stopPropagation() { this.propagationStopped = true }
}

class FakeEl {
	tagName: string
	id = ''
	scrolledIntoView = false
	className = ''
	classList = new FakeClassList()
	dataset: Record<string, string> = {}
	hidden = false
	value = ''
	title = ''
	type = ''
	children: FakeEl[] = []
	parentNode: FakeEl | null = null
	attributes = new Map<string, string>()
	private listeners = new Map<string, ((e: any) => void)[]>()
	private _textContent = ''
	ownerDocument: any

	constructor(tagName = 'DIV', ownerDocument: any = null) {
		this.tagName = tagName.toUpperCase()
		this.ownerDocument = ownerDocument
	}

	get textContent() { return this._textContent }
	set textContent(val: string) {
		this._textContent = val
		if (val === '') this.children = []
	}

	setAttribute(name: string, val: string) {
		this.attributes.set(name, val)
	}
	removeAttribute(name: string) {
		this.attributes.delete(name)
	}
	scrollIntoView() {
		this.scrolledIntoView = true
	}
	closest(selector: string): FakeEl | null {
		if (this.className === selector.slice(1)) return this
		return this.parentNode?.closest(selector) ?? null
	}
	getAttribute(name: string) {
		return this.attributes.get(name) ?? null
	}
	appendChild<T extends FakeEl>(child: T): T {
		child.parentNode = this
		this.children.push(child)
		return child
	}
	contains(node: any): boolean {
		if (node === this) return true
		return this.children.some(child => child.contains(node))
	}
	addEventListener(type: string, fn: (e: any) => void) {
		const list = this.listeners.get(type) ?? []
		list.push(fn)
		this.listeners.set(type, list)
	}
	removeEventListener(type: string, fn: (e: any) => void) {
		const list = this.listeners.get(type)
		if (!list) return
		const idx = list.indexOf(fn)
		if (idx >= 0) list.splice(idx, 1)
	}
	dispatch(type: string, init: ConstructorParameters<typeof FakeEvent>[1] = {}) {
		const event = new FakeEvent(type, { ...init, target: init.target ?? this })
		this.dispatchEvent(event)
		return event
	}
	private dispatchEvent(event: FakeEvent) {
		for (const listener of [...(this.listeners.get(event.type) ?? [])]) listener(event)
		if (!event.propagationStopped && !['focus', 'blur'].includes(event.type)) {
			this.parentNode?.dispatchEvent(event)
		}
	}
	focus() {
		const previous: FakeEl | null = this.ownerDocument.activeElement
		if (previous === this) return
		this.ownerDocument.activeElement = this
		previous?.blur(this)
		this.dispatch('focus', { relatedTarget: previous })
	}
	blur(relatedTarget: FakeEl | null = null) {
		if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = relatedTarget
		this.dispatch('blur', { relatedTarget })
		this.dispatch('focusout', { relatedTarget })
	}

}

function createFakeFilterDOM() {
	const docListeners = new Map<string, ((e: any) => void)[]>()
	const doc = {
		activeElement: null as FakeEl | null,
		createElement(tag: string) {
			return new FakeEl(tag, doc)
		},
		addEventListener(type: string, fn: (e: any) => void) {
			const list = docListeners.get(type) ?? []
			list.push(fn)
			docListeners.set(type, list)
		},
		removeEventListener(type: string, fn: (e: any) => void) {
			const list = docListeners.get(type)
			if (!list) return
			const idx = list.indexOf(fn)
			if (idx >= 0) list.splice(idx, 1)
		},
		dispatch(type: string, target: any) {
			const event = new FakeEvent(type, { target })
			for (const fn of [...(docListeners.get(type) ?? [])]) fn(event)
			return event
		},
	}

	const container = new FakeEl('DIV', doc)
	const input = new FakeEl('INPUT', doc)
	input.value = 'stale-value'
	const clearBtn = new FakeEl('BUTTON', doc)
	const historyToggleBtn = new FakeEl('BUTTON', doc)
	const historyPopover = new FakeEl('DIV', doc)
	historyPopover.hidden = true
	const historyList = new FakeEl('UL', doc)
	const historyClearBtn = new FakeEl('BUTTON', doc)

	historyPopover.appendChild(historyList)
	historyPopover.appendChild(historyClearBtn)
	container.appendChild(input)
	container.appendChild(clearBtn)
	container.appendChild(historyToggleBtn)
	container.appendChild(historyPopover)

	const elements = {
		container,
		input,
		clearBtn,
		historyToggleBtn,
		historyPopover,
		historyList,
		historyClearBtn,
	} as unknown as PanelFilterElements

	return { doc, elements, raw: { container, input, clearBtn, historyToggleBtn, historyPopover, historyList, historyClearBtn } }
}

async function flushHistoryUpdate() {
	await new Promise(resolve => setTimeout(resolve, 0))
}

describe('panel filter UI controller', () => {
	let controller: PanelFilterController | undefined
	let historyHandler: ReturnType<typeof registerRemoteHandler>

	beforeEach(async () => {
		await webextEnv.clearStorage()
		historyHandler = registerRemoteHandler({ changePanelFilterHistory }, 'BackgroundRemote')
	})

	afterEach(() => {
		controller?.dispose()
		controller = undefined
		historyHandler.destroy()
	})

	it('starts empty on open and emits live keywords without recording intermediate keystrokes', async () => {
		const emitted: string[][] = []
		const { elements, raw } = createFakeFilterDOM()
		controller = createPanelFilterController(elements, keywords => emitted.push(keywords))
		await controller.ready

		assert.equal(raw.input.value, '')
		assert.equal(raw.clearBtn.hidden, true)

		raw.input.value = 'ubu'
		raw.input.dispatch('input')
		raw.input.value = 'ubuntu iso'
		raw.input.dispatch('input')

		assert.equal(raw.clearBtn.hidden, false)
		assert.deepEqual(emitted, [['ubu'], ['ubuntu', 'iso']])

		const stored = await browser.storage.local.get(PANEL_FILTER_HISTORY_KEY)
		assert.equal(stored[PANEL_FILTER_HISTORY_KEY], undefined)
	})

	it('persists committed queries on Enter and blur, and supports keyboard navigation', async () => {
		await browser.storage.local.set({
			[PANEL_FILTER_HISTORY_KEY]: ['Debian 12', 'Ubuntu ISO'],
		})
		const emitted: string[][] = []
		const { elements, raw } = createFakeFilterDOM()
		controller = createPanelFilterController(elements, keywords => emitted.push(keywords))
		await controller.ready

		// ArrowDown opens dropdown and highlights first item
		raw.input.dispatch('keydown', { key: 'ArrowDown' })
		assert.equal(controller.isHistoryOpen(), true)
		assert.equal(raw.historyPopover.hidden, false)
		assert.equal(raw.historyList.children.length, 2)
		assert.equal(raw.historyList.children[0].classList.contains('active'), true)

		// ArrowDown moves to second item
		raw.input.dispatch('keydown', { key: 'ArrowDown' })
		assert.equal(raw.historyList.children[1].classList.contains('active'), true)
		assert.equal(raw.historyList.children[1].scrolledIntoView, true)
		assert.equal(raw.input.getAttribute('aria-activedescendant'), raw.historyList.children[1].id)

		// Enter applies second item, commits it to front of history, and closes dropdown
		raw.input.dispatch('keydown', { key: 'Enter' })
		await flushHistoryUpdate()

		assert.equal(raw.input.value, 'Ubuntu ISO')
		assert.equal(controller.isHistoryOpen(), false)
		assert.deepEqual(emitted[emitted.length - 1], ['ubuntu', 'iso'])
		const stored = await browser.storage.local.get(PANEL_FILTER_HISTORY_KEY)
		assert.deepEqual(stored[PANEL_FILTER_HISTORY_KEY], ['Ubuntu ISO', 'Debian 12'])

		// Blur commits new typed query
		raw.input.value = '  fedora workstation  '
		raw.input.dispatch('input')
		raw.input.blur()
		await flushHistoryUpdate()

		const storedAfterBlur = await browser.storage.local.get(PANEL_FILTER_HISTORY_KEY)
		assert.deepEqual(storedAfterBlur[PANEL_FILTER_HISTORY_KEY], [
			'fedora workstation',
			'Ubuntu ISO',
			'Debian 12',
		])
	})

	it('closes dropdown on first Escape without clearing query, and clears filter on second Escape', async () => {
		await browser.storage.local.set({
			[PANEL_FILTER_HISTORY_KEY]: ['alpha beta', 'alpha gamma'],
		})
		const emitted: string[][] = []
		const { elements, raw } = createFakeFilterDOM()
		controller = createPanelFilterController(elements, keywords => emitted.push(keywords))
		await controller.ready

		raw.input.value = 'alpha'
		raw.input.dispatch('input')
		raw.input.focus()
		assert.equal(controller.isHistoryOpen(), true)

		const firstEsc = raw.input.dispatch('keydown', { key: 'Escape' })
		assert.equal(firstEsc.propagationStopped, true)
		assert.equal(controller.isHistoryOpen(), false)
		assert.equal(raw.input.value, 'alpha')

		const secondEsc = raw.input.dispatch('keydown', { key: 'Escape' })
		assert.equal(secondEsc.propagationStopped, true)
		assert.equal(raw.input.value, '')
		assert.deepEqual(emitted[emitted.length - 1], [])
	})

	it('prevents blur race via mousedown preventDefault, removes single entries, clears history, and syncs storage changes', async () => {
		await browser.storage.local.set({
			[PANEL_FILTER_HISTORY_KEY]: ['one', 'two'],
		})
		const { elements, raw } = createFakeFilterDOM()
		controller = createPanelFilterController(elements, () => { })
		await controller.ready

		raw.input.focus()
		assert.equal(raw.historyList.children.length, 2)

		const firstItem = raw.historyList.children[0]
		const removeBtn = firstItem.children[1]
		assert.equal(firstItem.dispatch('mousedown').defaultPrevented, true)
		assert.equal(removeBtn.dispatch('mousedown').defaultPrevented, true)
		assert.equal(raw.historyClearBtn.dispatch('mousedown').defaultPrevented, true)

		// Remove single entry
		removeBtn.dispatch('click')
		await flushHistoryUpdate()
		let stored = await browser.storage.local.get(PANEL_FILTER_HISTORY_KEY)
		assert.deepEqual(stored[PANEL_FILTER_HISTORY_KEY], ['two'])

		// Clear all history
		raw.historyClearBtn.dispatch('click')
		await flushHistoryUpdate()
		stored = await browser.storage.local.get(PANEL_FILTER_HISTORY_KEY)
		assert.deepEqual(stored[PANEL_FILTER_HISTORY_KEY], [])
		assert.equal(controller.isHistoryOpen(), false)

		// External storage change syncs immediately
		await browser.storage.local.set({
			[PANEL_FILTER_HISTORY_KEY]: ['from-other-window'],
		})
		raw.historyToggleBtn.dispatch('click')
		assert.equal(controller.isHistoryOpen(), true)
		assert.equal(raw.historyList.children.length, 1)
		assert.equal(raw.historyList.children[0].dataset.query, 'from-other-window')
	})
	it('does not consume history shortcuts during IME composition', async () => {
		await browser.storage.local.set({ [PANEL_FILTER_HISTORY_KEY]: ['alpha beta', 'alpha gamma'] })
		const { elements, raw } = createFakeFilterDOM()
		controller = createPanelFilterController(elements, () => {})
		await controller.ready
		raw.input.value = 'alpha'
		raw.input.focus()
		raw.input.dispatch('keydown', { key: 'ArrowDown' })

		for (const key of ['ArrowDown', 'Enter', 'Escape']) {
			assert.equal(raw.input.dispatch('keydown', { key, isComposing: true }).defaultPrevented, false)
		}
		assert.equal(raw.input.value, 'alpha')
		assert.equal(controller.isHistoryOpen(), true)
		assert.equal(raw.historyList.children[0].classList.contains('active'), true)
	})

	it('keeps history controls reachable as focus moves within the filter', async () => {
		await browser.storage.local.set({ [PANEL_FILTER_HISTORY_KEY]: ['one', 'two'] })
		const { elements, raw, doc } = createFakeFilterDOM()
		controller = createPanelFilterController(elements, () => {})
		await controller.ready

		raw.input.focus()
		raw.historyToggleBtn.focus()
		assert.equal(controller.isHistoryOpen(), true)

		const removeButton = raw.historyList.children[0].children[1]
		removeButton.focus()
		assert.equal(controller.isHistoryOpen(), true)
		removeButton.dispatch('click')
		await flushHistoryUpdate()
		assert.equal(doc.activeElement, raw.historyList.children[0].children[1])

		raw.historyClearBtn.focus()
		raw.historyClearBtn.dispatch('keydown', { key: 'Escape' })
		assert.equal(controller.isHistoryOpen(), false)
		assert.equal(doc.activeElement, raw.historyToggleBtn)
	})

	it('serializes concurrent record, remove, and clear operations from different views', async () => {
		await browser.storage.local.set({ [PANEL_FILTER_HISTORY_KEY]: ['older'] })
		const first = createFakeFilterDOM()
		const second = createFakeFilterDOM()
		controller = createPanelFilterController(first.elements, () => {})
		const other = createPanelFilterController(second.elements, () => {})
		try {
			await Promise.all([controller.ready, other.ready])
			first.raw.input.value = 'first'
			second.raw.input.value = 'second'
			await Promise.all([controller.commitCurrentQuery(), other.commitCurrentQuery()])
			let stored = await browser.storage.local.get(PANEL_FILTER_HISTORY_KEY)
			assert.deepEqual(stored[PANEL_FILTER_HISTORY_KEY], ['second', 'first', 'older'])
			await Promise.all([
				changePanelFilterHistory({ type: 'remove', query: 'first' }),
				changePanelFilterHistory({ type: 'record', query: 'third' }),
			])
			stored = await browser.storage.local.get(PANEL_FILTER_HISTORY_KEY)
			assert.deepEqual(stored[PANEL_FILTER_HISTORY_KEY], ['third', 'second', 'older'])

			await Promise.all([
				changePanelFilterHistory({ type: 'clear' }),
				changePanelFilterHistory({ type: 'record', query: 'after clear' }),
			])
			stored = await browser.storage.local.get(PANEL_FILTER_HISTORY_KEY)
			assert.deepEqual(stored[PANEL_FILTER_HISTORY_KEY], ['after clear'])
		} finally {
			other.dispose()
		}
	})

})
