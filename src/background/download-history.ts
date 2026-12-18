import { getURLMatchingKey, isValidProtocolURL } from '../common/common.js'
import {
	DownloadHistoryEntry,
	DownloadHistoryImportSummary,
	DownloadHistoryQuery,
	DownloadHistoryQueryResult,
	DownloadHistoryRecordInput,
	DownloadHistoryStatus,
	applyHistoryFilters,
	getHistoryHostFromUrlKey,
	getHistoryImportDedupeKey,
	mapTaskStateToHistoryStatus,
	matchesHistorySearch,
	parseHistoryCsv,
} from '../common/download-history.js'
import type { DownloadState, TaskData } from '../common/task-data.js'
import { idbCursorRequest, idbRequest, idbTransaction } from '../util/storage.js'

export const DOWNLOAD_HISTORY_DB_NAME = 'download_history'
export const DOWNLOAD_HISTORY_STORE_NAME = 'entries'
export const DOWNLOAD_HISTORY_DB_VERSION = 1

export const DOWNLOAD_HISTORY_INDEXES = {
	byUrlKeyStatus: 'by_urlKey_status',
	byUrlKey: 'by_urlKey',
	byHost: 'by_host',
	byStatus: 'by_status',
	byUpdatedDate: 'by_updatedDate',
	byImported: 'by_imported',
} as const

interface StoredHistoryEntry extends DownloadHistoryEntry {
	/** Numeric mirror of `imported` because IndexedDB forbids boolean keys. */
	importedIndex: 0 | 1
}

function toStoredRecord(
	input: DownloadHistoryRecordInput,
): Omit<StoredHistoryEntry, 'id'> {
	return {
		...input,
		importedIndex: input.imported ? 1 : 0,
	}
}

function toPublicEntry(stored: StoredHistoryEntry): DownloadHistoryEntry {
	const { importedIndex: _importedIndex, ...entry } = stored
	return entry
}

function toIsoDate(value: Date | string | undefined | null, fallback: string): string {
	if (value instanceof Date) {
		return Number.isNaN(value.getTime()) ? fallback : value.toISOString()
	}
	if (typeof value === 'string') {
		const parsed = new Date(value)
		if (!Number.isNaN(parsed.getTime())) return parsed.toISOString()
	}
	return fallback
}

function optionalIsoDate(value: Date | string | undefined | null): string | null {
	if (value === undefined || value === null) return null
	if (value instanceof Date) {
		return Number.isNaN(value.getTime()) ? null : value.toISOString()
	}
	if (typeof value === 'string') {
		const parsed = new Date(value)
		if (!Number.isNaN(parsed.getTime())) return parsed.toISOString()
	}
	return null
}

function buildRecordFromTask(
	data: Readonly<TaskData>,
	nowIso = new Date().toISOString(),
): DownloadHistoryRecordInput | undefined {
	const rawUrl = data.submittedUrl ?? data.url
	const urlKey = getURLMatchingKey(rawUrl)
	if (!urlKey) return undefined

	const createdDate = toIsoDate(data.creationDate, nowIso)
	const completedDate = optionalIsoDate(data.completedDate)
	const status = mapTaskStateToHistoryStatus(data.state)
	const updatedDate = completedDate && status === 'downloaded' ? completedDate : createdDate
	const referrer = data.referrer && isValidProtocolURL(data.referrer) ? data.referrer : null

	return {
		urlKey,
		url: rawUrl,
		host: getHistoryHostFromUrlKey(urlKey),
		filename: data.filename || '',
		status,
		totalSize: typeof data.totalSize === 'number' && Number.isFinite(data.totalSize)
			? data.totalSize
			: null,
		createdDate,
		updatedDate,
		completedDate,
		referrer,
		imported: false,
		importDate: null,
	}
}

export class DownloadHistoryStore {
	private dbPromise?: Promise<IDBDatabase>
	private db?: IDBDatabase

	constructor(private readonly dbName = DOWNLOAD_HISTORY_DB_NAME) { }

	private openDatabase(): Promise<IDBDatabase> {
		if (!this.dbPromise) {
			this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
				const request = indexedDB.open(this.dbName, DOWNLOAD_HISTORY_DB_VERSION)
				request.onupgradeneeded = () => {
					const db = request.result
					const store = db.objectStoreNames.contains(DOWNLOAD_HISTORY_STORE_NAME)
						? request.transaction!.objectStore(DOWNLOAD_HISTORY_STORE_NAME)
						: db.createObjectStore(DOWNLOAD_HISTORY_STORE_NAME, {
							keyPath: 'id',
							autoIncrement: true,
						})
					if (!store.indexNames.contains(DOWNLOAD_HISTORY_INDEXES.byUrlKeyStatus)) {
						store.createIndex(DOWNLOAD_HISTORY_INDEXES.byUrlKeyStatus, ['urlKey', 'status'])
					}
					if (!store.indexNames.contains(DOWNLOAD_HISTORY_INDEXES.byUrlKey)) {
						store.createIndex(DOWNLOAD_HISTORY_INDEXES.byUrlKey, 'urlKey')
					}
					if (!store.indexNames.contains(DOWNLOAD_HISTORY_INDEXES.byHost)) {
						store.createIndex(DOWNLOAD_HISTORY_INDEXES.byHost, 'host')
					}
					if (!store.indexNames.contains(DOWNLOAD_HISTORY_INDEXES.byStatus)) {
						store.createIndex(DOWNLOAD_HISTORY_INDEXES.byStatus, 'status')
					}
					if (!store.indexNames.contains(DOWNLOAD_HISTORY_INDEXES.byUpdatedDate)) {
						store.createIndex(DOWNLOAD_HISTORY_INDEXES.byUpdatedDate, 'updatedDate')
					}
					if (!store.indexNames.contains(DOWNLOAD_HISTORY_INDEXES.byImported)) {
						store.createIndex(DOWNLOAD_HISTORY_INDEXES.byImported, 'importedIndex')
					}
				}
				idbRequest(request).then(db => {
					this.db = db
					resolve(db)
				}, err => {
					this.dbPromise = undefined
					reject(err)
				})
			})
		}
		return this.dbPromise
	}

	async init(): Promise<IDBDatabase> {
		return this.openDatabase()
	}

	async isAvailable(): Promise<boolean> {
		try {
			await this.openDatabase()
			return true
		} catch {
			return false
		}
	}

	close(): void {
		this.db?.close()
		this.db = undefined
		this.dbPromise = undefined
	}

	private async store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
		const db = await this.openDatabase()
		return db.transaction(DOWNLOAD_HISTORY_STORE_NAME, mode)
			.objectStore(DOWNLOAD_HISTORY_STORE_NAME)
	}

	async addEntry(input: DownloadHistoryRecordInput): Promise<number> {
		const store = await this.store('readwrite')
		const key = await idbRequest(store.add(toStoredRecord(input)))
		return Number(key)
	}

	async recordTaskCreated(data: Readonly<TaskData>): Promise<number | undefined> {
		const nowIso = new Date().toISOString()
		const record = buildRecordFromTask(data, nowIso)
		if (!record) return undefined
		record.updatedDate = nowIso
		return this.addEntry(record)
	}

	async seedFromTask(data: Readonly<TaskData>): Promise<number | undefined> {
		const record = buildRecordFromTask(data)
		if (!record) return undefined
		return this.addEntry(record)
	}

	async getEntry(id: number): Promise<DownloadHistoryEntry | undefined> {
		const store = await this.store('readonly')
		const stored = await idbRequest<StoredHistoryEntry | undefined>(store.get(id))
		return stored ? toPublicEntry(stored) : undefined
	}

	async hasDownloaded(urlKey: string): Promise<boolean> {
		if (!urlKey) return false
		const store = await this.store('readonly')
		const index = store.index(DOWNLOAD_HISTORY_INDEXES.byUrlKeyStatus)
		const matchedKey = await idbRequest(index.getKey([urlKey, 'downloaded']))
		return matchedKey !== undefined
	}

	async updateEntry(
		id: number,
		patch: Partial<DownloadHistoryRecordInput>,
	): Promise<boolean> {
		const db = await this.openDatabase()
		const tx = db.transaction(DOWNLOAD_HISTORY_STORE_NAME, 'readwrite')
		const store = tx.objectStore(DOWNLOAD_HISTORY_STORE_NAME)
		const existing = await idbRequest<StoredHistoryEntry | undefined>(store.get(id))
		if (!existing) {
			await idbTransaction(tx)
			return false
		}
		const updated: StoredHistoryEntry = {
			...existing,
			...patch,
			id,
		}
		updated.importedIndex = updated.imported ? 1 : 0
		await Promise.all([idbTransaction(tx), idbRequest(store.put(updated))])
		return true
	}

	async syncTaskUpdate(
		historyId: number,
		data: Readonly<TaskData>,
		patch: Partial<TaskData>,
	): Promise<void> {
		const historyPatch: Partial<DownloadHistoryRecordInput> = {}
		let changed = false

		if (patch.state !== undefined) {
			historyPatch.status = mapTaskStateToHistoryStatus(data.state)
			changed = true
		}
		if (patch.filename !== undefined) {
			historyPatch.filename = data.filename || ''
			changed = true
		}
		if (patch.totalSize !== undefined) {
			historyPatch.totalSize = typeof data.totalSize === 'number' && Number.isFinite(data.totalSize)
				? data.totalSize
				: null
			changed = true
		}
		if (patch.completedDate !== undefined) {
			historyPatch.completedDate = optionalIsoDate(data.completedDate)
			changed = true
		}
		if (patch.submittedUrl !== undefined || patch.url !== undefined) {
			const rawUrl = data.submittedUrl ?? data.url
			const urlKey = getURLMatchingKey(rawUrl)
			if (urlKey) {
				historyPatch.url = rawUrl
				historyPatch.urlKey = urlKey
				historyPatch.host = getHistoryHostFromUrlKey(urlKey)
				changed = true
			}
		}

		if (!changed) return
		historyPatch.updatedDate = new Date().toISOString()
		await this.updateEntry(historyId, historyPatch)
	}

	async markIncompleteRemovedAsFailed(
		historyId: number,
		currentState: DownloadState,
	): Promise<void> {
		if (currentState === 'completed' || currentState === 'failed') return
		await this.updateEntry(historyId, {
			status: 'failed',
			updatedDate: new Date().toISOString(),
		})
	}

	private async computeUrlCounts(store: IDBObjectStore): Promise<Map<string, number>> {
		const counts = new Map<string, number>()
		const index = store.index(DOWNLOAD_HISTORY_INDEXES.byUrlKey)
		for await (const cursor of idbCursorRequest(index.openKeyCursor())) {
			const key = String(cursor.key)
			counts.set(key, (counts.get(key) ?? 0) + 1)
		}
		return counts
	}

	async getAllEntries(): Promise<DownloadHistoryEntry[]> {
		const store = await this.store('readonly')
		const index = store.index(DOWNLOAD_HISTORY_INDEXES.byUpdatedDate)
		const entries: DownloadHistoryEntry[] = []
		for await (const cursor of idbCursorRequest(
			index.openCursor(null, 'prev') as IDBRequest<IDBCursorWithValue | null>,
		)) {
			entries.push(toPublicEntry(cursor.value as StoredHistoryEntry))
		}
		return entries
	}

	async query(query: DownloadHistoryQuery = {}): Promise<DownloadHistoryQueryResult> {
		const db = await this.openDatabase()
		const tx = db.transaction(DOWNLOAD_HISTORY_STORE_NAME, 'readonly')
		const store = tx.objectStore(DOWNLOAD_HISTORY_STORE_NAME)

		const search = (query.search || '').trim().toLowerCase()
		const status = query.status && query.status !== 'all' ? query.status : undefined
		const source = query.source && query.source !== 'all' ? query.source : undefined
		const duplicates = query.duplicates || 'all'
		const offset = Math.max(0, Math.floor(query.offset ?? 0))
		const limit = query.limit !== undefined ? Math.max(0, Math.floor(query.limit)) : undefined

		let matching: DownloadHistoryEntry[]
		if (duplicates === 'all') {
			matching = []
			if (status && !source) {
				const raw = await idbRequest<StoredHistoryEntry[]>(
					store.index(DOWNLOAD_HISTORY_INDEXES.byStatus).getAll(status),
				)
				for (const row of raw) {
					const entry = toPublicEntry(row)
					if (!search || matchesHistorySearch(entry, search)) matching.push(entry)
				}
				matching.sort((a, b) =>
					a.updatedDate !== b.updatedDate ? (a.updatedDate > b.updatedDate ? -1 : 1) : b.id - a.id)
			} else if (source && !status) {
				const raw = await idbRequest<StoredHistoryEntry[]>(
					store.index(DOWNLOAD_HISTORY_INDEXES.byImported).getAll(source === 'imported' ? 1 : 0),
				)
				for (const row of raw) {
					const entry = toPublicEntry(row)
					if (!search || matchesHistorySearch(entry, search)) matching.push(entry)
				}
				matching.sort((a, b) =>
					a.updatedDate !== b.updatedDate ? (a.updatedDate > b.updatedDate ? -1 : 1) : b.id - a.id)
			} else {
				const index = store.index(DOWNLOAD_HISTORY_INDEXES.byUpdatedDate)
				for await (const cursor of idbCursorRequest(
					index.openCursor(null, 'prev') as IDBRequest<IDBCursorWithValue | null>,
				)) {
					const entry = toPublicEntry(cursor.value as StoredHistoryEntry)
					if (status && entry.status !== status) continue
					if (source === 'imported' && !entry.imported) continue
					if (source === 'native' && entry.imported) continue
					if (search && !matchesHistorySearch(entry, search)) continue
					matching.push(entry)
				}
			}
		} else {
			const urlCounts = duplicates === 'duplicates' ? await this.computeUrlCounts(store) : undefined
			const raw = await idbRequest<StoredHistoryEntry[]>(store.getAll())
			const allEntries = raw.map(toPublicEntry)
			matching = applyHistoryFilters(allEntries, query, urlCounts)
		}

		await idbTransaction(tx)
		const total = matching.length
		const allIds = matching.map(entry => entry.id)
		const items = limit === undefined
			? matching.slice(offset)
			: matching.slice(offset, offset + limit)

		return { items, total, allIds }
	}

	async getEntriesByIds(ids: readonly number[]): Promise<DownloadHistoryEntry[]> {
		if (!ids.length) return []
		const db = await this.openDatabase()
		const tx = db.transaction(DOWNLOAD_HISTORY_STORE_NAME, 'readonly')
		const store = tx.objectStore(DOWNLOAD_HISTORY_STORE_NAME)
		const results = await Promise.all(
			ids.map(id => idbRequest<StoredHistoryEntry | undefined>(store.get(id))),
		)
		await idbTransaction(tx)
		const entries: DownloadHistoryEntry[] = []
		for (const row of results) {
			if (row) entries.push(toPublicEntry(row))
		}
		return entries
	}

	async deleteItems(ids: readonly number[]): Promise<number> {
		const validIds = Array.from(new Set(ids.filter(id => Number.isSafeInteger(id) && id > 0)))
		if (!validIds.length) return 0
		const db = await this.openDatabase()
		const tx = db.transaction(DOWNLOAD_HISTORY_STORE_NAME, 'readwrite')
		const store = tx.objectStore(DOWNLOAD_HISTORY_STORE_NAME)
		for (const id of validIds) {
			void store.delete(id)
		}
		await idbTransaction(tx)
		return validIds.length
	}

	async clear(): Promise<void> {
		const db = await this.openDatabase()
		const tx = db.transaction(DOWNLOAD_HISTORY_STORE_NAME, 'readwrite')
		const store = tx.objectStore(DOWNLOAD_HISTORY_STORE_NAME)
		await Promise.all([idbTransaction(tx), idbRequest(store.clear())])
	}

	async importCsv(
		csvText: string,
		importTimestamp = new Date().toISOString(),
	): Promise<DownloadHistoryImportSummary> {
		const { records, invalid } = parseHistoryCsv(csvText, importTimestamp)
		if (!records.length) {
			return { imported: 0, skippedDuplicates: 0, invalid }
		}

		const db = await this.openDatabase()
		const tx = db.transaction(DOWNLOAD_HISTORY_STORE_NAME, 'readwrite')
		const store = tx.objectStore(DOWNLOAD_HISTORY_STORE_NAME)
		const byUrlKey = store.index(DOWNLOAD_HISTORY_INDEXES.byUrlKey)

		const seenKeysByUrl = new Map<string, Set<string>>()
		const seenStatusByUrl = new Map<string, Set<string>>()
		let imported = 0
		let skippedDuplicates = 0

		for (const record of records) {
			let seenKeys = seenKeysByUrl.get(record.urlKey)
			let seenStatuses = seenStatusByUrl.get(record.urlKey)
			if (!seenKeys || !seenStatuses) {
				seenKeys = new Set<string>()
				seenStatuses = new Set<string>()
				const existingRows = await idbRequest<StoredHistoryEntry[]>(byUrlKey.getAll(record.urlKey))
				for (const row of existingRows) {
					seenKeys.add(getHistoryImportDedupeKey(row))
					seenStatuses.add(row.status)
				}
				seenKeysByUrl.set(record.urlKey, seenKeys)
				seenStatusByUrl.set(record.urlKey, seenStatuses)
			}

			const dedupeKey = getHistoryImportDedupeKey(record)
			const isDuplicate = seenKeys.has(dedupeKey) ||
				(!record.completedDate && seenStatuses.has(record.status))
			if (isDuplicate) {
				skippedDuplicates++
				continue
			}

			await idbRequest(store.add(toStoredRecord(record)))
			seenKeys.add(dedupeKey)
			seenStatuses.add(record.status)
			imported++
		}

		await idbTransaction(tx)
		return { imported, skippedDuplicates, invalid }
	}
}

export const DownloadHistory = new DownloadHistoryStore()

export type { DownloadHistoryEntry, DownloadHistoryStatus }
