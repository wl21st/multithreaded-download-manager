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
		assert.equal(db.version, 3)
		assert.ok(db.objectStoreNames.contains(DOWNLOAD_HISTORY_STORE_NAME))
		const tx = db.transaction(DOWNLOAD_HISTORY_STORE_NAME, 'readonly')
		const os = tx.objectStore(DOWNLOAD_HISTORY_STORE_NAME)
		assert.equal(os.keyPath, 'id')
		assert.equal(os.autoIncrement, true)
		for (const indexName of Object.values(DOWNLOAD_HISTORY_INDEXES)) {
			assert.ok(os.indexNames.contains(indexName), `missing index ${indexName}`)
		}
		assert.deepEqual(os.index(DOWNLOAD_HISTORY_INDEXES.byUrlKeyStatus).keyPath, ['urlKey', 'status'])
		assert.deepEqual(os.index(DOWNLOAD_HISTORY_INDEXES.byNormalizedUrlKeyStatus).keyPath, ['normalizedUrlKey', 'status'])
		assert.deepEqual(os.index(DOWNLOAD_HISTORY_INDEXES.byNormalizedFinalUrlKeyStatus).keyPath, ['normalizedFinalUrlKey', 'status'])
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

		// v1 -> v3 upgrade creates finalUrlKey and normalized indexes and backfills existing rows (R2, H6)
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
					const os = tx.objectStore(DOWNLOAD_HISTORY_STORE_NAME)
					os.add({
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
					os.add({
						urlKey: 'https://v1.example/dl?click=1?click=1',
						url: 'https://v1.example/dl?click=1?click=1',
						host: 'v1.example',
						filename: 'dl.zip',
						status: 'downloaded',
						totalSize: 200,
						createdDate: '2026-12-01T00:00:00.000Z',
						updatedDate: '2026-12-01T00:02:00.000Z',
						completedDate: '2026-12-01T00:02:00.000Z',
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
				assert.equal(db.version, 3)
				const os = db.transaction(DOWNLOAD_HISTORY_STORE_NAME, 'readonly')
					.objectStore(DOWNLOAD_HISTORY_STORE_NAME)
				assert.ok(os.indexNames.contains(DOWNLOAD_HISTORY_INDEXES.byFinalUrlKeyStatus))
				assert.ok(os.indexNames.contains(DOWNLOAD_HISTORY_INDEXES.byNormalizedUrlKeyStatus))
				assert.ok(os.indexNames.contains(DOWNLOAD_HISTORY_INDEXES.byNormalizedFinalUrlKeyStatus))
				assert.equal(await upgraded.hasDownloaded('https://v1.example/a.zip'), true)
				assert.equal(await upgraded.hasDownloaded('https://v1.example/dl?click=1'), false)
				assert.equal(await upgraded.hasDownloaded('https://v1.example/dl?click=1', { normalized: true }), true)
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

		assert.deepEqual(await store.findBlockingHistoryMatches(['https://status.example/downloaded.bin']), {
			statuses: ['downloaded'], downloadedKeys: ['https://status.example/downloaded.bin'],
		})
		assert.deepEqual((await store.findBlockingHistoryMatches(['https://status.example/queued.bin'])).statuses, ['queued'])
		assert.deepEqual((await store.findBlockingHistoryMatches(['https://status.example/downloading.bin'])).statuses, ['downloading'])
		assert.deepEqual((await store.findBlockingHistoryMatches(['https://status.example/paused.bin'])).statuses, ['paused'])
		assert.deepEqual((await store.findBlockingHistoryMatches(['https://status.example/failed.bin'])).statuses, [])

		// excludeId skips self row
		assert.deepEqual(
			(await store.findBlockingHistoryMatches(['https://status.example/paused.bin'], { excludeId: ids.get('paused') })).statuses,
			[],
		)

		// Fire-and-forget markIncompleteRemovedAsFailed is awaited by subsequent reads
		void store.markIncompleteRemovedAsFailed(ids.get('queued')!, 'queued')
		assert.deepEqual((await store.findBlockingHistoryMatches(['https://status.example/queued.bin'])).statuses, [])
		assert.equal((await store.getEntry(ids.get('queued')!))?.status, 'failed')
	})

	it('reports every distinct blocking status for one URL', async () => {
		const url = 'https://status.example/several.bin'
		await store.addEntry({
			urlKey: url,
			url,
			host: 'status.example',
			filename: 'several-downloaded.bin',
			status: 'downloaded',
			totalSize: null,
			createdDate: '2026-12-20T00:00:00.000Z',
			updatedDate: '2026-12-20T00:00:00.000Z',
			completedDate: '2026-12-20T00:01:00.000Z',
			referrer: null,
			imported: false,
			importDate: null,
		})
		await store.addEntry({
			urlKey: url,
			url,
			host: 'status.example',
			filename: 'several-paused.bin',
			status: 'paused',
			totalSize: null,
			createdDate: '2026-12-20T00:00:00.000Z',
			updatedDate: '2026-12-20T00:00:00.000Z',
			completedDate: null,
			referrer: null,
			imported: false,
			importDate: null,
		})
		assert.deepEqual(await store.findBlockingHistoryMatches([url]), {
			statuses: ['downloaded', 'paused'], downloadedKeys: [url],
		})
	})

	it('stores normalizedUrlKey/normalizedFinalUrlKey on all writes, upgrades v2->v3, and queries normalized indexes (H1–H5, H7–H8, H10)', async () => {
		const S = 'https://a.com/dl?click=1'
		const D = `${S}?click=1`
		const F = 'https://cdn.a.com/f?t=x'
		const FD = `${F}?t=x`

		// H1: recordTaskCreated with D stores raw urlKey and collapsed normalizedUrlKey
		const id1 = await store.recordTaskCreated({
			type: 'MultithreadedTask',
			url: D,
			submittedUrl: D,
			filename: 'd.bin',
			filenameTemplate: '*name*',
			state: 'completed',
			creationDate: new Date('2026-12-20T00:00:00.000Z'),
			completedDate: new Date('2026-12-20T00:01:00.000Z'),
			inum: 1,
		})
		const entry1 = await store.getEntry(id1!)
		assert.equal(entry1?.url, D)
		assert.equal(entry1?.urlKey, D)
		assert.equal(entry1?.normalizedUrlKey, S)
		assert.equal(entry1?.normalizedFinalUrlKey, undefined)

		// H10: hasDownloaded normalized vs raw default
		assert.equal(await store.hasDownloaded(S, { normalized: true }), true)
		assert.equal(await store.hasDownloaded(S), false)

		// H2: redirected task stores normalizedFinalUrlKey
		const id2 = await store.recordTaskCreated({
			type: 'MultithreadedTask',
			url: FD,
			submittedUrl: D,
			filename: 'f.bin',
			filenameTemplate: '*name*',
			state: 'downloaded' as any,
			creationDate: new Date('2026-12-20T00:00:00.000Z'),
			inum: 1,
		})
		const entry2 = await store.getEntry(id2!)
		assert.equal(entry2?.urlKey, D)
		assert.equal(entry2?.normalizedUrlKey, S)
		assert.equal(entry2?.finalUrlKey, FD)
		assert.equal(entry2?.normalizedFinalUrlKey, F)

		// H3: syncTaskUpdate URL patch updates both raw and normalized keys
		const D2 = 'https://b.com/dl?submit=1?submit=1'
		const S2 = 'https://b.com/dl?submit=1'
		await store.syncTaskUpdate(
			id1!,
			{
				type: 'MultithreadedTask',
				url: D2,
				submittedUrl: D2,
				filename: 'd2.bin',
				filenameTemplate: '*name*',
				state: 'completed',
				creationDate: new Date('2026-12-20T00:00:00.000Z'),
				inum: 1,
			},
			{ url: D2, submittedUrl: D2 },
		)
		const patched = await store.getEntry(id1!)
		assert.equal(patched?.url, D2)
		assert.equal(patched?.urlKey, D2)
		assert.equal(patched?.normalizedUrlKey, S2)
		assert.equal(patched?.normalizedFinalUrlKey, undefined)

		// H4: CSV import writes normalizedUrlKey and re-import is idempotent
		const csvUrl = 'https://csv.example/get?click=1?click=1'
		const csvNorm = 'https://csv.example/get?click=1'
		const csv = `url,status\n${csvUrl},downloaded`
		assert.deepEqual(await store.importCsv(csv, '2026-12-20T01:00:00.000Z'), {
			imported: 1, skippedDuplicates: 0, invalid: 0,
		})
		const csvRows = await store.query({ source: 'imported' })
		assert.equal(csvRows.items[0].urlKey, csvUrl)
		assert.equal(csvRows.items[0].normalizedUrlKey, csvNorm)
		assert.deepEqual(await store.importCsv(csv, '2026-12-20T02:00:00.000Z'), {
			imported: 0, skippedDuplicates: 1, invalid: 0,
		})

		// H7 & H8: findBlockingHistoryStatus normalized vs raw default, all blocking statuses, failed ignored, excludeId
		for (const status of ['downloaded', 'queued', 'downloading', 'paused', 'failed'] as const) {
			const statusBase = `https://norm-status.example/${status}?k=1`
			const statusDup = `${statusBase}?k=1`
			const sid = await store.addEntry({
				urlKey: statusDup,
				url: statusDup,
				host: 'norm-status.example',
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
			assert.deepEqual(
				(await store.findBlockingHistoryMatches([statusBase], { normalized: true })).statuses,
				status === 'failed' ? [] : [status],
			)
			assert.deepEqual((await store.findBlockingHistoryMatches([statusBase])).statuses, [])
			if (status !== 'failed') {
				assert.deepEqual(
					(await store.findBlockingHistoryMatches([statusBase], { normalized: true, excludeId: sid })).statuses,
					[],
				)
			}
		}

		// H5: v2 -> v3 upgrade backfills normalizedUrlKey and normalizedFinalUrlKey
		const v2DbName = `download_history_v2_${Date.now()}_${Math.random().toString(36).slice(2)}`
		try {
			await new Promise<void>((resolve, reject) => {
				const req = indexedDB.open(v2DbName, 2)
				req.onupgradeneeded = () => {
					const db = req.result
					const os = db.createObjectStore(DOWNLOAD_HISTORY_STORE_NAME, { keyPath: 'id', autoIncrement: true })
					os.createIndex(DOWNLOAD_HISTORY_INDEXES.byUrlKeyStatus, ['urlKey', 'status'])
					os.createIndex(DOWNLOAD_HISTORY_INDEXES.byFinalUrlKeyStatus, ['finalUrlKey', 'status'])
					os.createIndex(DOWNLOAD_HISTORY_INDEXES.byUrlKey, 'urlKey')
					os.createIndex(DOWNLOAD_HISTORY_INDEXES.byHost, 'host')
					os.createIndex(DOWNLOAD_HISTORY_INDEXES.byStatus, 'status')
					os.createIndex(DOWNLOAD_HISTORY_INDEXES.byUpdatedDate, 'updatedDate')
					os.createIndex(DOWNLOAD_HISTORY_INDEXES.byImported, 'importedIndex')
				}
				req.onsuccess = () => {
					const db = req.result
					const tx = db.transaction(DOWNLOAD_HISTORY_STORE_NAME, 'readwrite')
					const os = tx.objectStore(DOWNLOAD_HISTORY_STORE_NAME)
					os.add({
						urlKey: D, url: D, host: 'a.com', filename: 'd.bin', status: 'downloaded',
						totalSize: 100, createdDate: '2026-12-01T00:00:00.000Z',
						updatedDate: '2026-12-01T00:01:00.000Z', completedDate: '2026-12-01T00:01:00.000Z',
						referrer: null, imported: false, importDate: null, importedIndex: 0,
					})
					os.add({
						urlKey: 'https://origin.example/go', url: 'https://origin.example/go',
						finalUrlKey: FD, finalUrl: FD, host: 'origin.example', filename: 'f.bin', status: 'downloaded',
						totalSize: 100, createdDate: '2026-12-01T00:00:00.000Z',
						updatedDate: '2026-12-01T00:02:00.000Z', completedDate: '2026-12-01T00:02:00.000Z',
						referrer: null, imported: false, importDate: null, importedIndex: 0,
					})
					os.add({
						urlKey: 'https://plain.example/x.bin', url: 'https://plain.example/x.bin',
						host: 'plain.example', filename: 'x.bin', status: 'downloaded',
						totalSize: 100, createdDate: '2026-12-01T00:00:00.000Z',
						updatedDate: '2026-12-01T00:03:00.000Z', completedDate: '2026-12-01T00:03:00.000Z',
						referrer: null, imported: false, importDate: null, importedIndex: 0,
					})
					tx.oncomplete = () => { db.close(); resolve() }
					tx.onerror = () => reject(tx.error)
				}
				req.onerror = () => reject(req.error)
			})

			const upgradedV2 = new DownloadHistoryStore(v2DbName)
			try {
				const db = await upgradedV2.init()
				assert.equal(db.version, 3)
				const os = db.transaction(DOWNLOAD_HISTORY_STORE_NAME, 'readonly')
					.objectStore(DOWNLOAD_HISTORY_STORE_NAME)
				assert.ok(os.indexNames.contains(DOWNLOAD_HISTORY_INDEXES.byNormalizedUrlKeyStatus))
				assert.ok(os.indexNames.contains(DOWNLOAD_HISTORY_INDEXES.byNormalizedFinalUrlKeyStatus))
				assert.equal(await upgradedV2.hasDownloaded(S, { normalized: true }), true)
				assert.equal(await upgradedV2.hasDownloaded(F, { normalized: true }), true)
				assert.equal(await upgradedV2.hasDownloaded('https://plain.example/x.bin', { normalized: true }), true)
				assert.equal(await upgradedV2.hasDownloaded(S), false)
			} finally {
				upgradedV2.close()
			}
		} finally {
			indexedDB.deleteDatabase(v2DbName)
		}
	})

	it('repairs stale active history rows when removing a failed task without overwriting downloaded or already-failed rows', async () => {
		const base = {
			host: 'cdn.example',
			filename: 'file.bin',
			totalSize: null,
			createdDate: '2026-12-01T10:00:00.000Z',
			updatedDate: '2026-12-01T10:00:00.000Z',
			completedDate: null,
			referrer: null,
			imported: false,
			importDate: null,
		}
		const staleDownloadingId = await store.addEntry({
			...base,
			urlKey: 'https://cdn.example/stale-dl.bin',
			url: 'https://cdn.example/stale-dl.bin',
			status: 'downloading',
		})
		const alreadyFailedId = await store.addEntry({
			...base,
			urlKey: 'https://cdn.example/already-failed.bin',
			url: 'https://cdn.example/already-failed.bin',
			status: 'failed',
		})
		const downloadedId = await store.addEntry({
			...base,
			urlKey: 'https://cdn.example/done.bin',
			url: 'https://cdn.example/done.bin',
			status: 'downloaded',
			completedDate: '2026-12-01T10:05:00.000Z',
		})

		await store.markIncompleteRemovedAsFailed(staleDownloadingId, 'failed')
		await store.markIncompleteRemovedAsFailed(alreadyFailedId, 'failed')
		await store.markIncompleteRemovedAsFailed(downloadedId, 'failed')

		assert.equal((await store.getEntry(staleDownloadingId))?.status, 'failed')
		assert.equal((await store.getEntry(alreadyFailedId))?.status, 'failed')
		assert.equal((await store.getEntry(alreadyFailedId))?.updatedDate, '2026-12-01T10:00:00.000Z')
		assert.equal((await store.getEntry(downloadedId))?.status, 'downloaded')
		assert.deepEqual((await store.findBlockingHistoryMatches(['https://cdn.example/stale-dl.bin'])).statuses, [])
	})

	it('reconciles orphaned active native history entries while keeping active, imported, and downloaded rows', async () => {
		const base = {
			host: 'cdn.example',
			filename: 'file.bin',
			totalSize: null,
			createdDate: '2026-12-01T10:00:00.000Z',
			updatedDate: '2026-12-01T10:00:00.000Z',
			completedDate: null,
			referrer: null,
			imported: false,
			importDate: null,
		}
		const orphanQueuedId = await store.addEntry({
			...base,
			urlKey: 'https://cdn.example/orphan-q.bin',
			url: 'https://cdn.example/orphan-q.bin',
			status: 'queued',
		})
		const orphanDownloadingId = await store.addEntry({
			...base,
			urlKey: 'https://cdn.example/orphan-d.bin',
			url: 'https://cdn.example/orphan-d.bin',
			status: 'downloading',
		})
		const orphanPausedId = await store.addEntry({
			...base,
			urlKey: 'https://cdn.example/orphan-p.bin',
			url: 'https://cdn.example/orphan-p.bin',
			status: 'paused',
		})
		const livePausedId = await store.addEntry({
			...base,
			urlKey: 'https://cdn.example/live-p.bin',
			url: 'https://cdn.example/live-p.bin',
			status: 'paused',
		})
		const importedPausedId = await store.addEntry({
			...base,
			urlKey: 'https://cdn.example/imported-p.bin',
			url: 'https://cdn.example/imported-p.bin',
			status: 'paused',
			imported: true,
			importDate: '2026-12-01T10:00:00.000Z',
		})
		const downloadedId = await store.addEntry({
			...base,
			urlKey: 'https://cdn.example/done.bin',
			url: 'https://cdn.example/done.bin',
			status: 'downloaded',
			completedDate: '2026-12-01T10:05:00.000Z',
		})

		const reconciled = await store.reconcileOrphanedActiveEntries(new Set([livePausedId]))
		assert.equal(reconciled, 3)

		assert.equal((await store.getEntry(orphanQueuedId))?.status, 'failed')
		assert.equal((await store.getEntry(orphanDownloadingId))?.status, 'failed')
		assert.equal((await store.getEntry(orphanPausedId))?.status, 'failed')
		assert.equal((await store.getEntry(livePausedId))?.status, 'paused')
		assert.equal((await store.getEntry(importedPausedId))?.status, 'paused')
		assert.equal((await store.getEntry(downloadedId))?.status, 'downloaded')
	})

	it('does not bump updatedDate or count rows when reconcile has nothing to repair', async () => {
		const base = {
			host: 'cdn.example', filename: 'file.bin', totalSize: null,
			createdDate: '2026-12-01T10:00:00.000Z', updatedDate: '2026-12-01T10:00:00.000Z',
			completedDate: null, referrer: null, imported: false, importDate: null,
		}
		const liveId = await store.addEntry({
			...base, urlKey: 'https://cdn.example/live.bin', url: 'https://cdn.example/live.bin', status: 'downloading',
		})
		const failedId = await store.addEntry({
			...base, urlKey: 'https://cdn.example/f.bin', url: 'https://cdn.example/f.bin', status: 'failed',
		})
		assert.equal(await store.reconcileOrphanedActiveEntries(new Set([liveId])), 0)
		assert.equal((await store.getEntry(liveId))?.status, 'downloading')
		assert.equal((await store.getEntry(liveId))?.updatedDate, base.updatedDate)
		assert.equal((await store.getEntry(failedId))?.updatedDate, base.updatedDate)
		assert.equal(await store.reconcileOrphanedActiveEntries(new Set()), 1)
		assert.equal(await store.reconcileOrphanedActiveEntries(new Set()), 0)
	})

	it('markIncompleteRemovedAsFailed ignores completed state and missing rows', async () => {
		const base = {
			host: 'cdn.example', filename: 'file.bin', totalSize: null,
			createdDate: '2026-12-01T10:00:00.000Z', updatedDate: '2026-12-01T10:00:00.000Z',
			completedDate: null, referrer: null, imported: false, importDate: null,
		}
		const id = await store.addEntry({
			...base, urlKey: 'https://cdn.example/c.bin', url: 'https://cdn.example/c.bin', status: 'downloading',
		})
		await store.markIncompleteRemovedAsFailed(id, 'completed')
		assert.equal((await store.getEntry(id))?.status, 'downloading')
		await store.markIncompleteRemovedAsFailed(999999, 'paused')
		assert.equal(await store.getEntry(999999), undefined)
	})

	it('findBlockingHistoryMatchesBatch deduplicates keys, uses one flush and one readonly transaction, and matches single lookups', async () => {
		const base = {
			host: 'batch.example', filename: 'file.bin', totalSize: null,
			createdDate: '2026-12-20T00:00:00.000Z', updatedDate: '2026-12-20T00:00:00.000Z',
			completedDate: null, referrer: null, imported: false, importDate: null,
		}
		const repeatedBase = 'https://batch.example/dl?click=1'
		const repeatedDup = `${repeatedBase}?click=1`
		const redirectSubmitted = 'https://batch.example/go'
		const redirectFinal = 'https://cdn.batch.example/target.bin'
		const pausedUrl = 'https://batch.example/paused.bin'
		const failedUrl = 'https://batch.example/failed.bin'
		const freshUrl = 'https://batch.example/fresh.bin'

		await store.addEntry({
			...base, urlKey: redirectSubmitted, url: redirectSubmitted, finalUrlKey: redirectFinal, finalUrl: redirectFinal,
			status: 'downloaded', completedDate: '2026-12-20T00:01:00.000Z',
		})
		await store.addEntry({
			...base, urlKey: repeatedDup, url: repeatedDup, status: 'queued',
		})
		const pausedId = await store.addEntry({
			...base, urlKey: pausedUrl, url: pausedUrl, status: 'paused',
		})
		await store.addEntry({
			...base, urlKey: failedUrl, url: failedUrl, status: 'failed',
		})

		const db = await (store as unknown as { openDatabase(): Promise<IDBDatabase> }).openDatabase()
		let readonlyTxCount = 0
		const originalTransaction = db.transaction.bind(db)
		db.transaction = ((storeNames: string | Iterable<string>, mode?: IDBTransactionMode, options?: IDBTransactionOptions) => {
			if (mode === 'readonly') readonlyTxCount++
			return originalTransaction(storeNames, mode, options)
		}) as typeof db.transaction

		let flushCount = 0
		const originalFlush = store.flushPendingWrites.bind(store)
		store.flushPendingWrites = async () => {
			flushCount++
			return originalFlush()
		}

		try {
			const groups = [
				[redirectSubmitted, redirectFinal],
				[redirectFinal],
				[repeatedBase],
				[pausedUrl],
				[failedUrl],
				[freshUrl],
				[],
			]

			const rawResults = await store.findBlockingHistoryMatchesBatch(groups, { normalized: false })
			assert.equal(flushCount, 1)
			assert.equal(readonlyTxCount, 1)
			assert.deepEqual(rawResults, [
				{ statuses: ['downloaded'], downloadedKeys: [redirectSubmitted, redirectFinal] },
				{ statuses: ['downloaded'], downloadedKeys: [redirectFinal] },
				{ statuses: [], downloadedKeys: [] },
				{ statuses: ['paused'], downloadedKeys: [] },
				{ statuses: [], downloadedKeys: [] },
				{ statuses: [], downloadedKeys: [] },
				{ statuses: [], downloadedKeys: [] },
			])

			// Normalized mode matches repeated-query URLs in one more flush + tx
			const normalizedResults = await store.findBlockingHistoryMatchesBatch(groups, { normalized: true })
			assert.equal(flushCount, 2)
			assert.equal(readonlyTxCount, 2)
			assert.deepEqual(normalizedResults[2], { statuses: ['queued'], downloadedKeys: [] })

			// excludeId excludes only the matching row
			const excludedResults = await store.findBlockingHistoryMatchesBatch(
				[[pausedUrl], [redirectFinal]],
				{ excludeId: pausedId },
			)
			assert.deepEqual(excludedResults, [
				{ statuses: [], downloadedKeys: [] },
				{ statuses: ['downloaded'], downloadedKeys: [redirectFinal] },
			])
			assert.deepEqual(await store.findBlockingHistoryMatchesBatch([]), [])
			assert.deepEqual(await store.findBlockingHistoryMatchesBatch([[], ['']]), [
				{ statuses: [], downloadedKeys: [] },
				{ statuses: [], downloadedKeys: [] },
			])
		} finally {
			db.transaction = originalTransaction
			store.flushPendingWrites = originalFlush
		}
	})
})
