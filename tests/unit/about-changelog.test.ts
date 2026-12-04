import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
	renderChangelog,
	loadAndRenderChangelog,
	ChangelogDOMDocument,
	ChangelogDOMNode,
} from '../../src/options/about-changelog.js'

class FakeElement implements ChangelogDOMNode {
	readonly tagName: string
	className = ''
	textContent: string | null = null
	readonly children: FakeElement[] = []

	constructor(tagName: string) {
		this.tagName = tagName
	}

	get firstChild(): FakeElement | null {
		return this.children.length > 0 ? this.children[0] : null
	}

	appendChild(node: ChangelogDOMNode): ChangelogDOMNode {
		this.children.push(node as FakeElement)
		return node
	}

	removeChild(node: ChangelogDOMNode): ChangelogDOMNode {
		const idx = this.children.indexOf(node as FakeElement)
		if (idx >= 0) this.children.splice(idx, 1)
		return node
	}
}

const fakeDoc: ChangelogDOMDocument = {
	createElement(tagName: string) {
		return new FakeElement(tagName)
	},
}

describe('src/options/about-changelog.ts', () => {
	it('renders parsed changelog releases safely using textContent and DOM nodes', () => {
		const container = new FakeElement('div')
		container.appendChild(new FakeElement('span'))

		const rendered = renderChangelog(
			container,
			{
				releases: [
					{
						version: '3.3.0',
						date: '2026-12-03',
						sections: [
							{
								title: 'Added',
								items: ['About tab with <script>alert(1)</script> literal text.'],
							},
						],
					},
					{
						version: '3.2.0',
						date: null,
						sections: [
							{
								title: 'Fixed',
								items: ['Previous release fix.'],
							},
						],
					},
				],
			},
			'Changelog is unavailable.',
			fakeDoc
		)

		assert.equal(rendered, true)
		assert.equal(container.children.length, 2)

		const first = container.children[0]
		assert.equal(first.tagName, 'section')
		assert.equal(first.className, 'changelog-release')
		assert.equal(first.children[0].children[0].textContent, '3.3.0')
		assert.equal(first.children[0].children[1].textContent, '2026-12-03')
		assert.equal(first.children[1].textContent, 'Added')
		assert.equal(
			first.children[2].children[0].textContent,
			'About tab with <script>alert(1)</script> literal text.'
		)

		const second = container.children[1]
		assert.equal(second.children[0].children.length, 1)
		assert.equal(second.children[0].children[0].textContent, '3.2.0')
	})

	it('renders localized fallback when data is empty or malformed', () => {
		for (const input of [null, undefined, {}, { releases: [] }, { releases: [{ version: '3.3.0', date: null, sections: [] }] }]) {
			const container = new FakeElement('div')
			const rendered = renderChangelog(container, input, 'Changelog is unavailable.', fakeDoc)
			assert.equal(rendered, false)
			assert.equal(container.children.length, 1)
			assert.equal(container.children[0].className, 'about-changelog-empty')
			assert.equal(container.children[0].textContent, 'Changelog is unavailable.')
		}
	})

	it('handles fetch errors and non-OK responses gracefully without throwing', async () => {
		const container1 = new FakeElement('div')
		const ok1 = await loadAndRenderChangelog(
			container1,
			'moz-extension://id/changelog.json',
			'Unavailable fallback',
			async () => ({ ok: false, async json() { return {} } }),
			fakeDoc
		)
		assert.equal(ok1, false)
		assert.equal(container1.children[0].textContent, 'Unavailable fallback')

		const container2 = new FakeElement('div')
		const ok2 = await loadAndRenderChangelog(
			container2,
			'moz-extension://id/changelog.json',
			'Unavailable fallback',
			async () => { throw new Error('network failure') },
			fakeDoc
		)
		assert.equal(ok2, false)
		assert.equal(container2.children[0].textContent, 'Unavailable fallback')

		const container3 = new FakeElement('div')
		const ok3 = await loadAndRenderChangelog(
			container3,
			'moz-extension://id/changelog.json',
			'Unavailable fallback',
			async () => ({
				ok: true,
				async json() {
					return {
						releases: [{ version: '3.3.0', date: '2026-12-03', sections: [{ title: 'Added', items: ['Item'] }] }],
					}
				},
			}),
			fakeDoc
		)
		assert.equal(ok3, true)
		assert.equal(container3.children.length, 1)
	})
})
