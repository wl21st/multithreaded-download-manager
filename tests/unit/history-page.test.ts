import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import '../helpers/webext-env.js'
import { DownloadHistoryStore } from '../../src/background/download-history.js'
import { DOWNLOAD_HISTORY_CSV_COLUMNS, parseHistoryCsv } from '../../src/common/download-history.js'

class FakeEl {
	tagName: string
	id = ''
	className = ''
	hidden = false
	disabled = false
	value = ''
	href = ''
	target = ''
	rel = ''
	download = ''
	type = ''
	files: { text: () => Promise<string> }[] | null = null
	dataset: Record<string, string> = {}
	children: FakeEl[] = []
	private _textContent = ''
	private listeners = new Map<string, ((e?: any) => any)[]>()
	private classes = new Set<string>()
	classList = {
		toggle: (name: string, force?: boolean) => {
			const next = force === undefined ? !this.classes.has(name) : Boolean(force)
			if (next) this.classes.add(name)
			else this.classes.delete(name)
			this.className = Array.from(this.classes).join(' ')
			return next
		},
		contains: (name: string) => this.classes.has(name),
	}
	constructor(tagName: string) {
		this.tagName = tagName.toUpperCase()
	}
	get textContent() { return this._textContent }
	set textContent(v: string) {
		this._textContent = v
		this.children = []
	}
	get innerText() { return this._textContent }
	set innerText(v: string) { this._textContent = v }
	appendChild(child: FakeEl) { this.children.push(child); return child }
	remove() { }
	getAttribute(_name: string) { return null }
	setAttribute(_name: string, _val: string) { }
	addEventListener(type: string, fn: (e?: any) => any) {
		const list = this.listeners.get(type) ?? []
		list.push(fn)
		this.listeners.set(type, list)
	}
	async dispatch(type: string) {
		for (const fn of this.listeners.get(type) ?? []) {
			await fn({ target: this })
		}
	}
	click() { void this.dispatch('click') }
}

describe('src/history/history.ts controller', () => {
	let origDocument: any
	let dbName = ''
	let store!: DownloadHistoryStore
	let initHistoryPage!: typeof import('../../src/history/history.js').initHistoryPage

	before(async () => {
		const g = globalThis as any
		origDocument = g.document
		g.document = undefined
		const mod = await import('../../src/history/history.js')
		initHistoryPage = mod.initHistoryPage
	})

	after(() => {
		;(globalThis as any).document = origDocument
	})

	it('filters history, exports filtered CSV, reports import summary, and handles deletes with confirmation', async () => {
		dbName = `history_page_test_${Date.now()}_${Math.random().toString(36).slice(2)}`
		store = new DownloadHistoryStore(dbName)

		const byId = new Map<string, FakeEl>()
		const make = (id: string, tag = 'div') => {
			const el = new FakeEl(tag)
			el.id = id
			byId.set(id, el)
			return el
		}
		const searchInput = make('history-search', 'input')
		const statusSelect = make('history-status-filter', 'select')
		statusSelect.value = 'all'
		const sourceSelect = make('history-source-filter', 'select')
		sourceSelect.value = 'all'
		const duplicatesSelect = make('history-duplicates-filter', 'select')
		duplicatesSelect.value = 'all'
		make('history-export-csv', 'button')
		make('history-import-csv', 'button')
		make('history-import-file', 'input')
		const deleteFilteredBtn = make('history-delete-filtered', 'button')
		make('history-clear-all', 'button')
		const banner = make('history-status-banner', 'div')
		banner.hidden = true
		const countSummary = make('history-count-summary', 'span')
		const tableBody = make('history-table-body', 'tbody')
		make('history-empty', 'div')
		make('history-prev-page', 'button')
		make('history-next-page', 'button')
		make('history-page-info', 'span')

		const g = globalThis as any
		g.document = {
			getElementById: (id: string) => byId.get(id) ?? null,
			querySelectorAll: () => [],
			createElement: (tag: string) => new FakeEl(tag),
			body: new FakeEl('body'),
		}

		let exportedFilename = ''
		let exportedCsv = ''
		let confirmAnswer = true
		const confirmMessages: string[] = []

		try {
			await store.addEntry({
				urlKey: 'https://cdn.example/a.zip',
				url: 'https://cdn.example/a.zip',
				host: 'cdn.example',
				filename: 'a.zip',
				status: 'downloaded',
				totalSize: 512,
				createdDate: '2026-12-01T00:00:00.000Z',
				updatedDate: '2026-12-01T00:01:00.000Z',
				completedDate: '2026-12-01T00:01:00.000Z',
				referrer: null,
				imported: false,
				importDate: null,
			})
			await store.addEntry({
				urlKey: 'https://cdn.example/a.zip',
				url: 'https://cdn.example/a.zip',
				host: 'cdn.example',
				filename: 'a-failed.zip',
				status: 'failed',
				totalSize: null,
				createdDate: '2026-12-02T00:00:00.000Z',
				updatedDate: '2026-12-02T00:01:00.000Z',
				completedDate: null,
				referrer: null,
				imported: false,
				importDate: null,
			})

			const controller = await initHistoryPage({
				backend: {
					queryDownloadHistory: q => store.query(q),
					getDownloadHistoryByIds: ids => store.getEntriesByIds(ids),
					deleteDownloadHistoryItems: ids => store.deleteItems(ids),
					clearDownloadHistory: () => store.clear(),
					importDownloadHistoryCsv: text => store.importCsv(text),
				},
				confirm: msg => {
					confirmMessages.push(msg)
					return confirmAnswer
				},
				downloadCsv: (filename, csvText) => {
					exportedFilename = filename
					exportedCsv = csvText
				},
				searchDebounceMs: 20,
			})

			assert.equal(tableBody.children.length, 2)
			assert.equal(countSummary.textContent, 'Showing 2 of 2')

			// Deduplicated filter shows canonical downloaded row
			duplicatesSelect.value = 'deduplicated'
			await duplicatesSelect.dispatch('change')
			await new Promise(r => setTimeout(r, 15))
			assert.equal(tableBody.children.length, 1)
			assert.equal(controller.getLastResult().items[0].status, 'downloaded')

			// Export deduplicated filtered CSV
			await controller.exportFiltered()
			assert.match(exportedFilename, /^download-history-\d{4}-\d{2}-\d{2}\.csv$/)
			assert.ok(exportedCsv.startsWith(DOWNLOAD_HISTORY_CSV_COLUMNS.join(',') + '\r\n'))
			const parsedExport = parseHistoryCsv(exportedCsv)
			assert.equal(parsedExport.records.length, 1)
			assert.equal(parsedExport.records[0].status, 'downloaded')

			// Import CSV reports imported, skippedDuplicates, invalid
			const importCsv = [
				'url,status',
				'https://cdn.example/a.zip,downloaded',
				'https://cdn.example/new.zip,downloaded',
				'bad-url,downloaded',
			].join('\n')
			await controller.importCsvText(importCsv)
			assert.equal(banner.textContent, 'Import complete: 1 imported, 1 skipped duplicate(s), 1 invalid.')

			// The old result must not be usable while the new search is still debouncing.
			const previousExport = exportedCsv
			confirmAnswer = false
			searchInput.value = 'a-failed.zip'
			await searchInput.dispatch('input')
			await deleteFilteredBtn.dispatch('click')
			await controller.exportFiltered()
			assert.deepEqual(confirmMessages, [])
			assert.equal(exportedCsv, previousExport)
			searchInput.value = ''

			// Delete filtered (failed only) respects confirmation cancel then accept
			duplicatesSelect.value = 'all'
			statusSelect.value = 'failed'
			await statusSelect.dispatch('change')
			await new Promise(r => setTimeout(r, 15))
			assert.equal(tableBody.children.length, 1)

			confirmAnswer = false
			await deleteFilteredBtn.dispatch('click')
			assert.equal(controller.getLastResult().total, 1)

			confirmAnswer = true
			await deleteFilteredBtn.dispatch('click')
			await new Promise(r => setTimeout(r, 10))
			assert.equal(controller.getLastResult().total, 0)
			assert.ok(confirmMessages.length >= 2)
		} finally {
			store.close()
			indexedDB.deleteDatabase(dbName)
		}
	})
})
