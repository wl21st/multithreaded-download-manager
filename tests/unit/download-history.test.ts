import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import '../helpers/webext-env.js'
import {
	DOWNLOAD_HISTORY_CSV_COLUMNS,
	DownloadHistoryEntry,
	applyHistoryFilters,
	deduplicateHistoryEntries,
	filterDuplicateUrlEntries,
	mapTaskStateToHistoryStatus,
	parseHistoryCsv,
	serializeHistoryCsv,
} from '../../src/common/download-history.js'
import {
	DOWNLOAD_HISTORY_INDEXES,
	DOWNLOAD_HISTORY_STORE_NAME,
	DownloadHistoryStore,
} from '../../src/background/download-history.js'

function makeEntry(overrides: Partial<DownloadHistoryEntry> & Pick<DownloadHistoryEntry, 'id' | 'url'>): DownloadHistoryEntry {
	const urlKey = overrides.urlKey ?? overrides.url.split('#', 1)[0]
	const host = overrides.host ?? new URL(urlKey).hostname.toLowerCase()
	return {
		urlKey,
		host,
		filename: overrides.filename ?? 'file.bin',
		status: overrides.status ?? 'downloaded',
		totalSize: overrides.totalSize ?? 1024,
		createdDate: overrides.createdDate ?? '2026-12-01T00:00:00.000Z',
		updatedDate: overrides.updatedDate ?? '2026-12-01T00:01:00.000Z',
		completedDate: overrides.completedDate !== undefined ? overrides.completedDate : '2026-12-01T00:01:00.000Z',
		referrer: overrides.referrer ?? null,
		imported: overrides.imported ?? false,
		importDate: overrides.importDate ?? null,
		...overrides,
	}
}

describe('src/common/download-history.ts', () => {
	it('maps task states to history statuses', () => {
		assert.equal(mapTaskStateToHistoryStatus('completed'), 'downloaded')
		assert.equal(mapTaskStateToHistoryStatus('saving'), 'downloading')
		assert.equal(mapTaskStateToHistoryStatus('queued'), 'queued')
		assert.equal(mapTaskStateToHistoryStatus('downloading'), 'downloading')
		assert.equal(mapTaskStateToHistoryStatus('paused'), 'paused')
		assert.equal(mapTaskStateToHistoryStatus('failed'), 'failed')
	})

	it('deduplicates preferring latest downloaded over newer failed, else newest updatedDate', () => {
		const entries: DownloadHistoryEntry[] = [
			makeEntry({
				id: 1,
				url: 'https://a.example/file.zip',
				status: 'downloaded',
				updatedDate: '2026-12-01T10:00:00.000Z',
				completedDate: '2026-12-01T10:00:00.000Z',
			}),
			makeEntry({
				id: 2,
				url: 'https://a.example/file.zip',
				status: 'failed',
				updatedDate: '2026-12-02T10:00:00.000Z',
				completedDate: null,
			}),
			makeEntry({
				id: 3,
				url: 'https://b.example/only-failed.bin',
				status: 'failed',
				updatedDate: '2026-12-01T08:00:00.000Z',
				completedDate: null,
			}),
			makeEntry({
				id: 4,
				url: 'https://b.example/only-failed.bin',
				status: 'failed',
				updatedDate: '2026-12-03T08:00:00.000Z',
				completedDate: null,
			}),
		]

		const deduped = deduplicateHistoryEntries(entries)
		assert.deepEqual(deduped.map(e => e.id), [4, 1])

		const dupesOnly = filterDuplicateUrlEntries(entries)
		assert.deepEqual(dupesOnly.map(e => e.id), [4, 2, 1, 3])
	})

	it('round-trips RFC 4180 CSV with quoted fields, commas, quotes, and newlines', () => {
		const entries: DownloadHistoryEntry[] = [
			makeEntry({
				id: 1,
				url: 'https://cdn.example/a,b.zip',
				filename: 'my "quoted"\nfile, v1.zip',
				status: 'downloaded',
				totalSize: 2048,
				referrer: 'https://page.example/post?id=1',
				imported: false,
				importDate: null,
			}),
			makeEntry({
				id: 2,
				url: 'https://cdn.example/failed.iso',
				filename: 'failed.iso',
				status: 'failed',
				totalSize: null,
				completedDate: null,
				referrer: null,
				imported: true,
				importDate: '2026-12-10T12:00:00.000Z',
			}),
		]

		const csv = serializeHistoryCsv(entries)
		assert.ok(csv.startsWith(DOWNLOAD_HISTORY_CSV_COLUMNS.join(',') + '\r\n'))

		const importTs = '2026-12-18T10:00:00.000Z'
		const parsed = parseHistoryCsv('\uFEFF' + csv, importTs)
		assert.equal(parsed.invalid, 0)
		assert.equal(parsed.records.length, 2)
		assert.equal(parsed.records[0].url, 'https://cdn.example/a,b.zip')
		assert.equal(parsed.records[0].filename, 'my "quoted"\nfile, v1.zip')
		assert.equal(parsed.records[0].status, 'downloaded')
		assert.equal(parsed.records[0].totalSize, 2048)
		assert.equal(parsed.records[0].imported, true)
		assert.equal(parsed.records[0].importDate, importTs)

		assert.equal(parsed.records[1].status, 'failed')
		assert.equal(parsed.records[1].totalSize, null)
		assert.equal(parsed.records[1].completedDate, null)
	})

	it('parses minimal URL-only CSVs and rejects invalid URLs', () => {
		const importTs = '2026-12-18T15:00:00.000Z'
		const csv = [
			'URL',
			'https://example.com/one.zip#frag',
			'http://example.com/two.tar.gz',
			'ftp://example.com/unsupported.bin',
			'not-a-url',
			'mailto:user@example.com',
			'',
		].join('\n')

		const parsed = parseHistoryCsv(csv, importTs)
		assert.equal(parsed.invalid, 3)
		assert.equal(parsed.records.length, 2)
		assert.equal(parsed.records[0].urlKey, 'https://example.com/one.zip')
		assert.equal(parsed.records[0].status, 'downloaded')
		assert.equal(parsed.records[0].imported, true)
		assert.equal(parsed.records[0].importDate, importTs)
		assert.equal(parsed.records[1].host, 'example.com')

		const noUrlHeader = parseHistoryCsv('name,size\nfoo.zip,123', importTs)
		assert.equal(noUrlHeader.records.length, 0)
		assert.equal(noUrlHeader.invalid, 1)
	})

	it('applies combined search, status, source, and duplicate filters', () => {
		const entries: DownloadHistoryEntry[] = [
			makeEntry({ id: 1, url: 'https://alpha.example/report.pdf', filename: 'report.pdf', status: 'downloaded', imported: false, updatedDate: '2026-12-01T00:00:00.000Z' }),
			makeEntry({ id: 2, url: 'https://alpha.example/report.pdf', filename: 'report-retry.pdf', status: 'failed', imported: false, completedDate: null, updatedDate: '2026-12-02T00:00:00.000Z' }),
			makeEntry({ id: 3, url: 'https://beta.example/imported.zip', filename: 'imported.zip', status: 'downloaded', imported: true, importDate: '2026-12-03T00:00:00.000Z', updatedDate: '2026-12-03T00:00:00.000Z' }),
		]

		assert.deepEqual(applyHistoryFilters(entries, { status: 'failed', search: 'alpha' }).map(e => e.id), [2])
		assert.deepEqual(applyHistoryFilters(entries, { source: 'imported' }).map(e => e.id), [3])
		assert.deepEqual(applyHistoryFilters(entries, { source: 'native', duplicates: 'deduplicated' }).map(e => e.id), [1])
		assert.deepEqual(applyHistoryFilters(entries, { duplicates: 'duplicates' }).map(e => e.id), [2, 1])
	})
})

describe('src/background/download-history.ts (DownloadHistoryStore)', () => {
	let dbName = ''
	let store!: DownloadHistoryStore

	beforeEach(() => {
		dbName = `download_history_test_${Date.now()}_${Math.random().toString(36).slice(2)}`
		store = new DownloadHistoryStore(dbName)
	})

	afterEach(() => {
		store.close()
		indexedDB.deleteDatabase(dbName)
	})

	it('creates the object store with autoIncrement id and all lean secondary indexes', async () => {
		const db = await store.init()
		assert.ok(db.objectStoreNames.contains(DOWNLOAD_HISTORY_STORE_NAME))
		const tx = db.transaction(DOWNLOAD_HISTORY_STORE_NAME, 'readonly')
		const os = tx.objectStore(DOWNLOAD_HISTORY_STORE_NAME)
		assert.equal(os.keyPath, 'id')
		assert.equal(os.autoIncrement, true)
		for (const indexName of Object.values(DOWNLOAD_HISTORY_INDEXES)) {
			assert.ok(os.indexNames.contains(indexName), `missing index ${indexName}`)
		}
		assert.deepEqual(os.index(DOWNLOAD_HISTORY_INDEXES.byUrlKeyStatus).keyPath, ['urlKey', 'status'])
	})

	it('retains multiple rows per URL so override failure never erases prior downloaded record', async () => {
		const url = 'https://cdn.example/archive.zip'
		const firstId = await store.addEntry({
			urlKey: url,
			url,
			host: 'cdn.example',
			filename: 'archive.zip',
			status: 'failed',
			totalSize: null,
			createdDate: '2026-12-01T10:00:00.000Z',
			updatedDate: '2026-12-01T10:00:00.000Z',
			completedDate: null,
			referrer: null,
			imported: false,
			importDate: null,
		})
		assert.equal(await store.hasDownloaded(url), false)

		const secondId = await store.addEntry({
			urlKey: url,
			url,
			host: 'cdn.example',
			filename: 'archive.zip',
			status: 'downloaded',
			totalSize: 4096,
			createdDate: '2026-12-01T11:00:00.000Z',
			updatedDate: '2026-12-01T11:01:00.000Z',
			completedDate: '2026-12-01T11:01:00.000Z',
			referrer: null,
			imported: false,
			importDate: null,
		})
		assert.notEqual(firstId, secondId)
		assert.equal(await store.hasDownloaded(url), true)

		// Override download starts and fails on its own row
		const thirdId = await store.addEntry({
			urlKey: url,
			url,
			host: 'cdn.example',
			filename: 'archive-override.zip',
			status: 'downloading',
			totalSize: 4096,
			createdDate: '2026-12-01T12:00:00.000Z',
			updatedDate: '2026-12-01T12:00:00.000Z',
			completedDate: null,
			referrer: null,
			imported: false,
			importDate: null,
		})
		await store.updateEntry(thirdId, { status: 'failed', updatedDate: '2026-12-01T12:02:00.000Z' })

		// Prior downloaded record remains intact!
		assert.equal(await store.hasDownloaded(url), true)
		assert.equal((await store.getEntry(secondId))?.status, 'downloaded')
		assert.equal((await store.getEntry(thirdId))?.status, 'failed')

		// Deleting the downloaded record makes URL eligible again
		await store.deleteItems([secondId])
		assert.equal(await store.hasDownloaded(url), false)
	})

	it('queries by status, source, search, and duplicates and performs idempotent CSV import', async () => {
		const csv = [
			DOWNLOAD_HISTORY_CSV_COLUMNS.join(','),
			'https://one.example/file.zip,file.zip,downloaded,100,2026-12-01T00:00:00.000Z,2026-12-01T00:01:00.000Z,2026-12-01T00:01:00.000Z,,false,',
			'https://two.example/bad.zip,bad.zip,failed,,2026-12-02T00:00:00.000Z,2026-12-02T00:01:00.000Z,,,false,',
			'https://one.example/file.zip,file-retry.zip,failed,,2026-12-03T00:00:00.000Z,2026-12-03T00:01:00.000Z,,,false,',
			'ftp://invalid.example/no.bin,no.bin,downloaded,,2026-12-04T00:00:00.000Z,2026-12-04T00:01:00.000Z,,,false,',
		].join('\r\n')

		const ts1 = '2026-12-18T12:00:00.000Z'
		const first = await store.importCsv(csv, ts1)
		assert.deepEqual(first, { imported: 3, skippedDuplicates: 0, invalid: 1 })
		assert.equal(await store.hasDownloaded('https://one.example/file.zip'), true)
		assert.equal(await store.hasDownloaded('https://two.example/bad.zip'), false)

		// Repeat import is idempotent
		const second = await store.importCsv(csv, '2026-12-18T13:00:00.000Z')
		assert.deepEqual(second, { imported: 0, skippedDuplicates: 3, invalid: 1 })

		// Query filters
		const importedOnly = await store.query({ source: 'imported' })
		assert.equal(importedOnly.total, 3)
		assert.ok(importedOnly.items.every(i => i.imported && i.importDate === ts1))

		const nativeOnly = await store.query({ source: 'native' })
		assert.equal(nativeOnly.total, 0)

		const failedOnly = await store.query({ status: 'failed' })
		assert.equal(failedOnly.total, 2)

		const deduped = await store.query({ duplicates: 'deduplicated' })
		assert.equal(deduped.total, 2)
		const oneEntry = deduped.items.find(i => i.host === 'one.example')
		assert.equal(oneEntry?.status, 'downloaded')

		const dupesOnly = await store.query({ duplicates: 'duplicates' })
		assert.equal(dupesOnly.total, 2)
		assert.ok(dupesOnly.items.every(i => i.host === 'one.example'))

		const searchMatch = await store.query({ search: 'retry' })
		assert.equal(searchMatch.total, 1)
		assert.equal(searchMatch.items[0].filename, 'file-retry.zip')

		await store.clear()
		assert.equal((await store.query()).total, 0)
	})

	it('tracks redirected finalUrlKey, matches both submitted and final URLs, and upgrades v1 databases', async () => {
		const submitted = 'https://origin.example/get?id=1'
		const finalUrl = 'https://cdn.example/files/release%2dv2.zip'
		const id = await store.recordTaskCreated({
			type: 'MultithreadedTask',
			url: submitted,
			submittedUrl: submitted,
			filename: 'release-v2.zip',
			filenameTemplate: '*name*',
			state: 'downloading',
			creationDate: new Date('2026-12-20T00:00:00.000Z'),
			inum: 1,
		})
		assert.ok(id)

		// Redirect updates finalUrlKey while preserving submitted urlKey
		const updated = await store.syncTaskUpdate(
			id!,
			{
				type: 'MultithreadedTask',
				url: finalUrl,
				submittedUrl: submitted,
				filename: 'release-v2.zip',
				filenameTemplate: '*name*',
				state: 'completed',
				creationDate: new Date('2026-12-20T00:00:00.000Z'),
				completedDate: new Date('2026-12-20T00:05:00.000Z'),
				inum: 1,
			},
			{ url: finalUrl, state: 'completed', completedDate: new Date('2026-12-20T00:05:00.000Z') },
		)
		assert.equal(updated, true)

		const entry = await store.getEntry(id!)
		assert.equal(entry?.urlKey, submitted)
		assert.equal(entry?.finalUrlKey, 'https://cdn.example/files/release-v2.zip')
		assert.equal(await store.hasDownloaded(submitted), true)
		assert.equal(await store.hasDownloaded('https://CDN.example:443/files/release-v2.zip#frag'), true)

		// Search also matches finalUrl
		const searchFinal = await store.query({ search: 'cdn.example/files' })
		assert.equal(searchFinal.total, 1)
		assert.equal(searchFinal.items[0].id, id)

		// v1 -> v2 upgrade creates by_finalUrlKey_status without losing existing rows
		const upgradeDbName = `download_history_v1_${Date.now()}_${Math.random().toString(36).slice(2)}`
		try {
			await new Promise<void>((resolve, reject) => {
				const req = indexedDB.open(upgradeDbName, 1)
				req.onupgradeneeded = () => {
					const db = req.result
					const os = db.createObjectStore(DOWNLOAD_HISTORY_STORE_NAME, { keyPath: 'id', autoIncrement: true })
					os.createIndex(DOWNLOAD_HISTORY_INDEXES.byUrlKeyStatus, ['urlKey', 'status'])
					os.createIndex(DOWNLOAD_HISTORY_INDEXES.byUrlKey, 'urlKey')
					os.createIndex(DOWNLOAD_HISTORY_INDEXES.byHost, 'host')
					os.createIndex(DOWNLOAD_HISTORY_INDEXES.byStatus, 'status')
					os.createIndex(DOWNLOAD_HISTORY_INDEXES.byUpdatedDate, 'updatedDate')
					os.createIndex(DOWNLOAD_HISTORY_INDEXES.byImported, 'importedIndex')
				}
				req.onsuccess = () => {
					const db = req.result
					const tx = db.transaction(DOWNLOAD_HISTORY_STORE_NAME, 'readwrite')
					tx.objectStore(DOWNLOAD_HISTORY_STORE_NAME).add({
						urlKey: 'https://v1.example/a.zip',
						url: 'https://v1.example/a.zip',
						host: 'v1.example',
						filename: 'a.zip',
						status: 'downloaded',
						totalSize: 100,
						createdDate: '2026-12-01T00:00:00.000Z',
						updatedDate: '2026-12-01T00:01:00.000Z',
						completedDate: '2026-12-01T00:01:00.000Z',
						referrer: null,
						imported: false,
						importDate: null,
						importedIndex: 0,
					})
					tx.oncomplete = () => { db.close(); resolve() }
					tx.onerror = () => reject(tx.error)
				}
				req.onerror = () => reject(req.error)
			})

			const upgraded = new DownloadHistoryStore(upgradeDbName)
			try {
				const db = await upgraded.init()
				const os = db.transaction(DOWNLOAD_HISTORY_STORE_NAME, 'readonly')
					.objectStore(DOWNLOAD_HISTORY_STORE_NAME)
				assert.ok(os.indexNames.contains(DOWNLOAD_HISTORY_INDEXES.byFinalUrlKeyStatus))
				assert.equal(await upgraded.hasDownloaded('https://v1.example/a.zip'), true)
			} finally {
				upgraded.close()
			}
		} finally {
			indexedDB.deleteDatabase(upgradeDbName)
		}
	})

	it('detects all non-failed statuses in findBlockingHistoryStatus, honors excludeId, and flushes pending writes', async () => {
		const statuses = ['downloaded', 'queued', 'downloading', 'paused', 'failed'] as const
		const ids = new Map<string, number>()
		for (const status of statuses) {
			const url = `https://status.example/${status}.bin`
			const id = await store.addEntry({
				urlKey: url,
				url,
				host: 'status.example',
				filename: `${status}.bin`,
				status,
				totalSize: null,
				createdDate: '2026-12-20T00:00:00.000Z',
				updatedDate: '2026-12-20T00:00:00.000Z',
				completedDate: status === 'downloaded' ? '2026-12-20T00:01:00.000Z' : null,
				referrer: null,
				imported: false,
				importDate: null,
			})
			ids.set(status, id)
		}

		assert.equal(await store.findBlockingHistoryStatus(['https://status.example/downloaded.bin']), 'downloaded')
		assert.equal(await store.findBlockingHistoryStatus(['https://status.example/queued.bin']), 'queued')
		assert.equal(await store.findBlockingHistoryStatus(['https://status.example/downloading.bin']), 'downloading')
		assert.equal(await store.findBlockingHistoryStatus(['https://status.example/paused.bin']), 'paused')
		assert.equal(await store.findBlockingHistoryStatus(['https://status.example/failed.bin']), undefined)

		// excludeId skips self row
		assert.equal(
			await store.findBlockingHistoryStatus(['https://status.example/paused.bin'], { excludeId: ids.get('paused') }),
			undefined,
		)

		// Fire-and-forget markIncompleteRemovedAsFailed is awaited by subsequent reads
		void store.markIncompleteRemovedAsFailed(ids.get('queued')!, 'queued')
		assert.equal(await store.findBlockingHistoryStatus(['https://status.example/queued.bin']), undefined)
		assert.equal((await store.getEntry(ids.get('queued')!))?.status, 'failed')
	})
})
