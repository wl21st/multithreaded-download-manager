import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as vm from 'node:vm'
import { fileURLToPath } from 'node:url'

function loadGuard(options?: { monitoredTimeoutMs?: number }, now?: () => number) {
	const here = path.dirname(fileURLToPath(import.meta.url))
	const scriptPath = path.resolve(here, '../../src/content/link-href-mutation-guard.js')
	const code = fs.readFileSync(scriptPath, 'utf-8')

	const warnings: string[] = []
	const docListeners: Array<{ type: string; fn: (e: any) => void; capture: boolean }> = []
	const winListeners: Array<{ type: string; fn: (e: any) => void }> = []
	let timerId = 0
	const scheduled = new Map<number, () => void>()

	class MockElement {
		baseURI = 'https://page.example/index.html'
		isConnected = true
		private attrs = new Map<string, string>()

		constructor(href?: string, readonly tagName = 'A') {
			if (href !== undefined) this.attrs.set('href', href)
		}

		matches(sel: string) {
			return (this.tagName === 'A' && sel.includes('a')) || (this.tagName === 'AREA' && sel.includes('area'))
		}

		hasAttribute(name: string) { return this.attrs.has(name) }
		getAttribute(name: string) { return this.attrs.get(name) ?? null }
		setAttribute(name: string, value: string) { this.attrs.set(name, String(value)) }
		removeAttribute(name: string) { this.attrs.delete(name) }
	}

	const doc = {
		addEventListener: (type: string, fn: (e: any) => void, capture = false) => {
			docListeners.push({ type, fn, capture: Boolean(capture) })
		},
		removeEventListener: (type: string, fn: (e: any) => void, capture = false) => {
			const idx = docListeners.findIndex(l => l.type === type && l.fn === fn && l.capture === Boolean(capture))
			if (idx !== -1) docListeners.splice(idx, 1)
		},
	}

	const win = {
		location: { href: 'https://page.example/index.html' },
		addEventListener: (type: string, fn: (e: any) => void) => {
			winListeners.push({ type, fn })
		},
		removeEventListener: (type: string, fn: (e: any) => void) => {
			const idx = winListeners.findIndex(l => l.type === type && l.fn === fn)
			if (idx !== -1) winListeners.splice(idx, 1)
		},
		setTimeout: (fn: () => void) => {
			const id = ++timerId
			scheduled.set(id, fn)
			return id
		},
		clearTimeout: (id: number) => {
			scheduled.delete(id)
		},
	}

	const context = vm.createContext({
		URL,
		Element: MockElement,
		Date: now ? Object.assign(class extends Date {}, { now }) : Date,
		console: { warn: (msg: string) => warnings.push(msg) },
		setTimeout: win.setTimeout,
		clearTimeout: win.clearTimeout,
	})

	vm.runInContext(code, context)
	const GuardClass = (context as any).LinkHrefMutationGuard
	const guard = new GuardClass(options)
	guard.attach(doc, win)

	const dispatch = (type: string, target: any, overrides: Record<string, unknown> = {}) => {
		const event = {
			type,
			isTrusted: true,
			button: 0,
			composedPath: () => (target ? [target] : []),
			...overrides,
		}
		for (const listener of [...docListeners]) {
			if (listener.type === type) listener.fn(event)
		}
	}

	const dispatchWin = (type: string) => {
		for (const listener of [...winListeners]) {
			if (listener.type === type) listener.fn({ type })
		}
	}

	return {
		MockElement,
		guard,
		warnings,
		docListeners,
		winListeners,
		scheduled,
		dispatch,
		dispatchWin,
	}
}

describe('LinkHrefMutationGuard', () => {
	it('restores click-time query mutations generically (?click=1, ?submit=1, path rewrite)', () => {
		const { MockElement, guard, warnings, dispatch } = loadGuard()

		const link1 = new MockElement('https://example.com/dl/1')
		dispatch('click', link1)
		link1.setAttribute('href', 'https://example.com/dl/1?click=1')
		assert.equal(guard.restoreIfMutated(link1), true)
		assert.equal(link1.getAttribute('href'), 'https://example.com/dl/1')

		const link2 = new MockElement('https://example.com/dl/2')
		dispatch('click', link2)
		link2.setAttribute('href', 'https://example.com/dl/2?submit=1')
		assert.equal(guard.restoreIfMutated(link2), true)
		assert.equal(link2.getAttribute('href'), 'https://example.com/dl/2')

		const link3 = new MockElement('/dl/old')
		dispatch('click', link3)
		link3.setAttribute('href', '/dl/rewritten?track=9')
		assert.equal(guard.restoreIfMutated(link3), true)
		assert.equal(link3.getAttribute('href'), '/dl/old')

		assert.equal(warnings.length, 3)
	})

	it('keeps earliest pointerdown/mousedown snapshot when mutated before click', () => {
		const { MockElement, guard, warnings, dispatch } = loadGuard()
		const link = new MockElement('https://example.com/dl/1')

		dispatch('pointerdown', link)
		link.setAttribute('href', 'https://example.com/dl/1?stage=pointerdown')
		dispatch('mousedown', link)
		link.setAttribute('href', 'https://example.com/dl/1?stage=mousedown')
		dispatch('click', link)
		link.setAttribute('href', 'https://example.com/dl/1?stage=click')

		assert.equal(guard.restoreIfMutated(link), true)
		assert.equal(link.getAttribute('href'), 'https://example.com/dl/1')
		assert.equal(warnings.length, 1)
	})

	it('removes href if a page handler added it during the gesture', () => {
		const { MockElement, guard, warnings, dispatch } = loadGuard()
		const link = new MockElement(undefined)

		dispatch('mousedown', link)
		link.setAttribute('href', 'https://example.com/dl/dynamic')
		dispatch('click', link)

		assert.equal(guard.restoreIfMutated(link), true)
		assert.equal(link.hasAttribute('href'), false)
		assert.equal(warnings.length, 1)
		assert.ok(warnings[0].includes('<absent>'))
	})

	it('preserves SPA href updates between clicks', () => {
		const { MockElement, guard, dispatch } = loadGuard()
		const link = new MockElement('https://example.com/dl/v1')

		dispatch('click', link)
		link.setAttribute('href', 'https://example.com/dl/v1?click=1')
		assert.equal(guard.restoreIfMutated(link), true)
		assert.equal(link.getAttribute('href'), 'https://example.com/dl/v1')

		// SPA updates link between clicks
		link.setAttribute('href', 'https://example.com/dl/v2')
		dispatch('click', link)
		link.setAttribute('href', 'https://example.com/dl/v2?click=1')
		assert.equal(guard.restoreIfMutated(link), true)
		assert.equal(link.getAttribute('href'), 'https://example.com/dl/v2')
	})

	it('matches monitored URLs ignoring fragments but preserving the exact query', () => {
		const { MockElement, guard, warnings, dispatch } = loadGuard({ monitoredTimeoutMs: 5000 })
		const link = new MockElement('https://example.com/dl/1')

		dispatch('mousedown', link)
		link.setAttribute('href', 'https://example.com/dl/1?submit=1')
		dispatch('click', link)
		assert.equal(guard.recordMonitoredClick(link, 'https://example.com/dl/1?submit=1#frag'), true)

		// Unrelated URL does not restore
		assert.equal(guard.restoreForMonitoredUrl('https://example.com/other'), false)
		assert.equal(link.getAttribute('href'), 'https://example.com/dl/1?submit=1')

		assert.equal(guard.restoreForMonitoredUrl('https://example.com/dl/1?submit=1?submit=1'), false)
		assert.equal(guard.restoreForMonitoredUrl('https://example.com/dl/1?submit=1'), true)
		assert.equal(link.getAttribute('href'), 'https://example.com/dl/1')
		assert.equal(warnings.length, 1)
	})

	it('strips URL userinfo credentials from warning logs', () => {
		const { MockElement, guard, warnings, dispatch } = loadGuard()
		const link = new MockElement('https://bob:topsecret@example.com/dl/secret')

		dispatch('click', link)
		link.setAttribute('href', 'https://bob:topsecret@example.com/dl/secret?click=1')
		assert.equal(guard.restoreIfMutated(link), true)
		assert.equal(warnings.length, 1)
		assert.equal(warnings[0].includes('bob'), false)
		assert.equal(warnings[0].includes('topsecret'), false)
	})

	it('clears snapshots on pointercancel/blur and removes all listeners on detach', () => {
		const { MockElement, guard, docListeners, winListeners, dispatch, dispatchWin } = loadGuard()
		assert.ok(docListeners.length > 0)
		assert.ok(winListeners.length > 0)

		const link = new MockElement('https://example.com/dl/1')
		dispatch('pointerdown', link)
		link.setAttribute('href', 'https://example.com/dl/1?click=1')
		dispatch('pointercancel', link)
		assert.equal(guard.restoreIfMutated(link), false)

		dispatch('mousedown', link)
		dispatchWin('blur')
		assert.equal(guard.restoreIfMutated(link), false)

		guard.detach()
		assert.equal(docListeners.length, 0)
		assert.equal(winListeners.length, 0)
	})

	it('can be evaluated twice in one content-script world (monitor + option-click registrations)', () => {
		const here = path.dirname(fileURLToPath(import.meta.url))
		const code = fs.readFileSync(path.resolve(here, '../../src/content/link-href-mutation-guard.js'), 'utf-8')
		const context = vm.createContext({ URL, Element: class { }, Date, console })
		vm.runInContext(code, context)
		assert.doesNotThrow(() => vm.runInContext(code, context))
		assert.equal(typeof (context as any).LinkHrefMutationGuard, 'function')
		assert.equal(vm.runInContext('typeof LinkHrefMutationGuard', context), 'function')
	})

	it('still restores after a long options-popup wait (default window outlasts the 15s prompt timeout)', () => {
		let clock = 1_000
		const { MockElement, guard, scheduled, dispatch } = loadGuard(undefined, () => clock)
		const link = new MockElement('https://example.com/dl/1')

		dispatch('click', link)
		link.setAttribute('href', 'https://example.com/dl/1?submit=1')
		assert.equal(guard.recordMonitoredClick(link, 'https://example.com/dl/1?submit=1'), true)

		clock += 14_900
		assert.equal(guard.restoreForMonitoredUrl('https://example.com/dl/1?submit=1'), true)
		assert.equal(link.getAttribute('href'), 'https://example.com/dl/1')
		assert.equal(scheduled.size, 0)
	})

	it('does not restore over a page update after the click', () => {
		const { MockElement, guard, dispatch } = loadGuard()
		const link = new MockElement('/dl/v1')

		dispatch('click', link)
		link.setAttribute('href', '/dl/v1?submit=1')
		guard.recordMonitoredClick(link, 'https://page.example/dl/v1?submit=1')
		link.setAttribute('href', '/dl/v2')
		assert.equal(guard.restoreForMonitoredUrl('https://page.example/dl/v1?submit=1'), false)
		assert.equal(link.getAttribute('href'), '/dl/v2')
	})

	for (const newestFirst of [false, true]) {
		it(`restores overlapping monitored clicks when cancellations arrive ${newestFirst ? 'newest' : 'oldest'} first`, () => {
			const { MockElement, guard, dispatch } = loadGuard()
			const link = new MockElement('/file')
			const firstHref = '/file?click=1'
			const secondHref = `${firstHref}?click=1?click=1`
			const firstUrl = new URL(firstHref, link.baseURI).href
			const secondUrl = new URL(secondHref, link.baseURI).href

			dispatch('pointerdown', link)
			dispatch('click', link)
			link.setAttribute('href', firstHref)
			assert.equal(guard.recordMonitoredClick(link, firstUrl), true)
			dispatch('pointerdown', link)
			dispatch('click', link)
			link.setAttribute('href', secondHref)
			assert.equal(guard.recordMonitoredClick(link, secondUrl), true)

			assert.equal(guard.restoreForMonitoredUrl(newestFirst ? secondUrl : firstUrl), newestFirst)
			assert.equal(link.getAttribute('href'), newestFirst ? firstHref : secondHref)
			assert.equal(guard.restoreForMonitoredUrl(newestFirst ? firstUrl : secondUrl), true)
			assert.equal(link.getAttribute('href'), '/file')
		})
	}

	it('keeps a page update between two monitored clicks even if the earlier click is cancelled', () => {
		const { MockElement, guard, dispatch } = loadGuard()
		const link = new MockElement('https://example.com/dl/1')
		dispatch('click', link)
		link.setAttribute('href', 'https://example.com/dl/1?submit=1')
		guard.recordMonitoredClick(link, 'https://example.com/dl/1?submit=1')

		link.setAttribute('href', 'https://example.com/dl/2')
		dispatch('click', link)
		link.setAttribute('href', 'https://example.com/dl/2?submit=1')
		guard.recordMonitoredClick(link, 'https://example.com/dl/2?submit=1')
		assert.equal(guard.restoreForMonitoredUrl('https://example.com/dl/1?submit=1'), false)
		assert.equal(guard.restoreForMonitoredUrl('https://example.com/dl/2?submit=1'), true)
		assert.equal(link.getAttribute('href'), 'https://example.com/dl/2')
	})
})
