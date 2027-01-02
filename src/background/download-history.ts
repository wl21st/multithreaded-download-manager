import { getURLMatchingKey, isValidProtocolURL } from '../common/common.js'
import {
	BLOCKING_HISTORY_STATUSES,
	BlockingHistoryMatches,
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
export const DOWNLOAD_HISTORY_DB_VERSION = 3

export const DOWNLOAD_HISTORY_INDEXES = {
	byUrlKeyStatus: 'by_urlKey_status',
	byFinalUrlKeyStatus: 'by_finalUrlKey_status',
	byNormalizedUrlKeyStatus: 'by_normalizedUrlKey_status',
	byNormalizedFinalUrlKeyStatus: 'by_normalizedFinalUrlKey_status',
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
	const record: Omit<StoredHistoryEntry, 'id'> = {
		...input,
		importedIndex: input.imported ? 1 : 0,
	}
	record.normalizedUrlKey =
		input.normalizedUrlKey ||
		getURLMatchingKey(input.url, { normalizeRepeatedQuery: true }) ||
		getURLMatchingKey(input.urlKey, { normalizeRepeatedQuery: true }) ||
		input.urlKey
	if (!record.finalUrlKey || record.finalUrlKey === record.urlKey) {
		delete record.finalUrlKey
		delete record.finalUrl
		delete record.normalizedFinalUrlKey
	} else {
		record.normalizedFinalUrlKey =
			input.normalizedFinalUrlKey ||
			getURLMatchingKey(record.finalUrl || undefined, { normalizeRepeatedQuery: true }) ||
			getURLMatchingKey(record.finalUrlKey, { normalizeRepeatedQuery: true }) ||
			record.finalUrlKey
	}
	return record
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
	const normalizedUrlKey = getURLMatchingKey(rawUrl, { normalizeRepeatedQuery: true }) ?? urlKey

	const effectiveKey = getURLMatchingKey(data.url)
	const hasDistinctFinalUrl = Boolean(effectiveKey && effectiveKey !== urlKey)
	const normalizedFinalUrlKey = hasDistinctFinalUrl
		? (getURLMatchingKey(data.url, { normalizeRepeatedQuery: true }) ?? effectiveKey!)
		: undefined
	const createdDate = toIsoDate(data.creationDate, nowIso)
	const completedDate = optionalIsoDate(data.completedDate)
	const status = mapTaskStateToHistoryStatus(data.state)
	const updatedDate = completedDate && status === 'downloaded' ? completedDate : createdDate
	const referrer = data.referrer && isValidProtocolURL(data.referrer) ? data.referrer : null

	return {
		urlKey,
		normalizedUrlKey,
		url: rawUrl,
		...(hasDistinctFinalUrl ? { finalUrlKey: effectiveKey, normalizedFinalUrlKey, finalUrl: data.url } : {}),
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
	private readonly pendingWrites = new Set<Promise<unknown>>()

	constructor(private readonly dbName = DOWNLOAD_HISTORY_DB_NAME) { }

	trackWrite<T>(promise: Promise<T>): Promise<T> {
		const tracked = promise.finally(() => {
			this.pendingWrites.delete(tracked)
		})
		this.pendingWrites.add(tracked)
		tracked.catch(() => { })
		return promise
	}

	async flushPendingWrites(): Promise<void> {
		while (this.pendingWrites.size > 0) {
			const snapshot = Array.from(this.pendingWrites)
			await Promise.all(snapshot.map(p => p.catch(() => { })))
		}
	}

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
					if (!store.indexNames.contains(DOWNLOAD_HISTORY_INDEXES.byFinalUrlKeyStatus)) {
						store.createIndex(DOWNLOAD_HISTORY_INDEXES.byFinalUrlKeyStatus, ['finalUrlKey', 'status'])
					}
					if (!store.indexNames.contains(DOWNLOAD_HISTORY_INDEXES.byNormalizedUrlKeyStatus)) {
						store.createIndex(DOWNLOAD_HISTORY_INDEXES.byNormalizedUrlKeyStatus, ['normalizedUrlKey', 'status'])
					}
					if (!store.indexNames.contains(DOWNLOAD_HISTORY_INDEXES.byNormalizedFinalUrlKeyStatus)) {
						store.createIndex(DOWNLOAD_HISTORY_INDEXES.byNormalizedFinalUrlKeyStatus, ['normalizedFinalUrlKey', 'status'])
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

					const cursorReq = store.openCursor()
					cursorReq.onsuccess = () => {
						const cursor = cursorReq.result
						if (!cursor) return
						const row = cursor.value as StoredHistoryEntry
						let dirty = false
						if (!row.normalizedUrlKey) {
							const computed =
								getURLMatchingKey(row.url, { normalizeRepeatedQuery: true }) ??
								getURLMatchingKey(row.urlKey, { normalizeRepeatedQuery: true }) ??
								row.urlKey
							if (computed) {
								row.normalizedUrlKey = computed
								dirty = true
							}
						}
						if (row.finalUrlKey && row.finalUrlKey !== row.urlKey && !row.normalizedFinalUrlKey) {
							const computedFinal =
								getURLMatchingKey(row.finalUrl || undefined, { normalizeRepeatedQuery: true }) ??
								getURLMatchingKey(row.finalUrlKey, { normalizeRepeatedQuery: true }) ??
								row.finalUrlKey
							if (computedFinal) {
								row.normalizedFinalUrlKey = computedFinal
								dirty = true
							}
						}
						if (dirty) {
							cursor.update(row)
						}
						cursor.continue()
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
		return this.trackWrite((async () => {
			const nowIso = new Date().toISOString()
			const record = buildRecordFromTask(data, nowIso)
			if (!record) return undefined
			record.updatedDate = nowIso
			return this.addEntry(record)
		})())
	}

	async seedFromTask(data: Readonly<TaskData>): Promise<number | undefined> {
		return this.trackWrite((async () => {
			const record = buildRecordFromTask(data)
			if (!record) return undefined
			return this.addEntry(record)
		})())
	}

	async getEntry(id: number): Promise<DownloadHistoryEntry | undefined> {
		await this.flushPendingWrites()
		const store = await this.store('readonly')
		const stored = await idbRequest<StoredHistoryEntry | undefined>(store.get(id))
		return stored ? toPublicEntry(stored) : undefined
	}

	async hasDownloaded(
		urlKey: string,
		options?: { normalized?: boolean },
	): Promise<boolean> {
		if (!urlKey) return false
		await this.flushPendingWrites()
		const normalized = Boolean(options?.normalized)
		const lookupKey = getURLMatchingKey(
			urlKey,
			normalized ? { normalizeRepeatedQuery: true } : undefined,
		) ?? urlKey
		const db = await this.openDatabase()
		const tx = db.transaction(DOWNLOAD_HISTORY_STORE_NAME, 'readonly')
		const store = tx.objectStore(DOWNLOAD_HISTORY_STORE_NAME)
		const byUrlKeyStatus = store.index(
			normalized ? DOWNLOAD_HISTORY_INDEXES.byNormalizedUrlKeyStatus : DOWNLOAD_HISTORY_INDEXES.byUrlKeyStatus,
		)
		const byFinalUrlKeyStatus = store.index(
			normalized ? DOWNLOAD_HISTORY_INDEXES.byNormalizedFinalUrlKeyStatus : DOWNLOAD_HISTORY_INDEXES.byFinalUrlKeyStatus,
		)
		const [matchedPrimary, matchedFinal] = await Promise.all([
			idbRequest(byUrlKeyStatus.getKey([lookupKey, 'downloaded'])),
			idbRequest(byFinalUrlKeyStatus.getKey([lookupKey, 'downloaded'])),
		])
		await idbTransaction(tx)
		return matchedPrimary !== undefined || matchedFinal !== undefined
	}

	private normalizeLookupKeys(urlKeys: readonly string[], normalized: boolean): string[] {
		const keyOpts = normalized ? { normalizeRepeatedQuery: true } : undefined
		const lookupKeys: string[] = []
		for (const raw of urlKeys) {
			if (!raw) continue
			const key = getURLMatchingKey(raw, keyOpts) ?? raw
			if (!lookupKeys.includes(key)) lookupKeys.push(key)
		}
		return lookupKeys
	}

	private async queryBlockingMatchesByKey(
		uniqueKeys: readonly string[],
		options?: { excludeId?: number; normalized?: boolean },
	): Promise<Map<string, Set<DownloadHistoryStatus>>> {
		const matchesByKey = new Map<string, Set<DownloadHistoryStatus>>()
		if (!uniqueKeys.length) return matchesByKey

		const normalized = Boolean(options?.normalized)
		const excludeId = options?.excludeId
		const db = await this.openDatabase()
		const tx = db.transaction(DOWNLOAD_HISTORY_STORE_NAME, 'readonly')
		const store = tx.objectStore(DOWNLOAD_HISTORY_STORE_NAME)
		const indexes = normalized
			? [
				store.index(DOWNLOAD_HISTORY_INDEXES.byNormalizedUrlKeyStatus),
				store.index(DOWNLOAD_HISTORY_INDEXES.byNormalizedFinalUrlKeyStatus),
			]
			: [
				store.index(DOWNLOAD_HISTORY_INDEXES.byUrlKeyStatus),
				store.index(DOWNLOAD_HISTORY_INDEXES.byFinalUrlKeyStatus),
			]

		const probes: Array<{ key: string; status: DownloadHistoryStatus; promise: Promise<boolean> }> = []
		for (const status of BLOCKING_HISTORY_STATUSES) {
			for (const key of uniqueKeys) {
				for (const index of indexes) {
					const promise = excludeId !== undefined
						? idbRequest<IDBValidKey[]>(index.getAllKeys([key, status]))
							.then(keys => keys.some(id => Number(id) !== excludeId))
						: idbRequest(index.getKey([key, status]))
							.then(matched => matched !== undefined)
					probes.push({ key, status, promise })
				}
			}
		}

		const results = await Promise.all(probes.map(probe => probe.promise))
		await idbTransaction(tx)

		for (let i = 0; i < probes.length; i++) {
			if (!results[i]) continue
			const { key, status } = probes[i]
			let matched = matchesByKey.get(key)
			if (!matched) {
				matched = new Set<DownloadHistoryStatus>()
				matchesByKey.set(key, matched)
			}
			matched.add(status)
		}
		return matchesByKey
	}

	private buildBlockingHistoryMatches(
		lookupKeys: readonly string[],
		matchesByKey: ReadonlyMap<string, ReadonlySet<DownloadHistoryStatus>>,
	): BlockingHistoryMatches {
		const matchedStatuses: DownloadHistoryStatus[] = []
		const downloadedKeys: string[] = []
		for (const status of BLOCKING_HISTORY_STATUSES) {
			let matchedStatus = false
			for (const key of lookupKeys) {
				if (!matchesByKey.get(key)?.has(status)) continue
				matchedStatus = true
				if (status !== 'downloaded') break
				downloadedKeys.push(key)
			}
			if (matchedStatus) matchedStatuses.push(status)
		}
		return { statuses: matchedStatuses, downloadedKeys }
	}

	async findBlockingHistoryMatches(
		urlKeys: readonly string[],
		options?: { excludeId?: number; normalized?: boolean },
	): Promise<BlockingHistoryMatches> {
		await this.flushPendingWrites()
		const lookupKeys = this.normalizeLookupKeys(urlKeys, Boolean(options?.normalized))
		if (!lookupKeys.length) return { statuses: [], downloadedKeys: [] }
		const matchesByKey = await this.queryBlockingMatchesByKey(lookupKeys, options)
		return this.buildBlockingHistoryMatches(lookupKeys, matchesByKey)
	}

	async findBlockingHistoryMatchesBatch(
		urlKeyGroups: readonly (readonly string[])[],
		options?: { excludeId?: number; normalized?: boolean },
	): Promise<BlockingHistoryMatches[]> {
		if (!urlKeyGroups.length) return []
		await this.flushPendingWrites()
		const normalized = Boolean(options?.normalized)
		const normalizedGroups = urlKeyGroups.map(group => this.normalizeLookupKeys(group, normalized))
		const uniqueKeysSet = new Set<string>()
		for (const group of normalizedGroups) {
			for (const key of group) uniqueKeysSet.add(key)
		}
		const uniqueKeys = [...uniqueKeysSet]
		if (!uniqueKeys.length) {
			return normalizedGroups.map(() => ({ statuses: [], downloadedKeys: [] }))
		}
		const matchesByKey = await this.queryBlockingMatchesByKey(uniqueKeys, options)
		return normalizedGroups.map(group => this.buildBlockingHistoryMatches(group, matchesByKey))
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
		updated.normalizedUrlKey =
			updated.normalizedUrlKey ||
			getURLMatchingKey(updated.url, { normalizeRepeatedQuery: true }) ||
			getURLMatchingKey(updated.urlKey, { normalizeRepeatedQuery: true }) ||
			updated.urlKey
		if (!updated.finalUrlKey || updated.finalUrlKey === updated.urlKey) {
			delete updated.finalUrlKey
			delete updated.finalUrl
			delete updated.normalizedFinalUrlKey
		} else {
			updated.normalizedFinalUrlKey =
				updated.normalizedFinalUrlKey ||
				getURLMatchingKey(updated.finalUrl || undefined, { normalizeRepeatedQuery: true }) ||
				getURLMatchingKey(updated.finalUrlKey, { normalizeRepeatedQuery: true }) ||
				updated.finalUrlKey
		}
		await Promise.all([idbTransaction(tx), idbRequest(store.put(updated))])
		return true
	}

	async syncTaskUpdate(
		historyId: number,
		data: Readonly<TaskData>,
		patch: Partial<TaskData>,
	): Promise<boolean> {
		return this.trackWrite((async () => {
			const historyPatch: Partial<DownloadHistoryRecordInput> = {}
			let changed = false

			if (patch.state !== undefined) {
				historyPatch.status = mapTaskStateToHistoryStatus(data.state)
				changed = true
				if (data.state === 'completed' && data.completedDate !== undefined) {
					historyPatch.completedDate = optionalIsoDate(data.completedDate)
				}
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
					historyPatch.normalizedUrlKey = getURLMatchingKey(rawUrl, { normalizeRepeatedQuery: true }) ?? urlKey
					historyPatch.host = getHistoryHostFromUrlKey(urlKey)
					const effectiveKey = getURLMatchingKey(data.url)
					if (effectiveKey && effectiveKey !== urlKey) {
						historyPatch.finalUrlKey = effectiveKey
						historyPatch.finalUrl = data.url
						historyPatch.normalizedFinalUrlKey = getURLMatchingKey(data.url, { normalizeRepeatedQuery: true }) ?? effectiveKey
					} else {
						historyPatch.finalUrlKey = undefined
						historyPatch.finalUrl = undefined
						historyPatch.normalizedFinalUrlKey = undefined
					}
					changed = true
				}
			}

			if (!changed) return true
			historyPatch.updatedDate = new Date().toISOString()
			return this.updateEntry(historyId, historyPatch)
		})())
	}

	async markIncompleteRemovedAsFailed(
		historyId: number,
		currentState: DownloadState,
	): Promise<void> {
		if (currentState === 'completed') return
		await this.trackWrite((async () => {
			const db = await this.openDatabase()
			const tx = db.transaction(DOWNLOAD_HISTORY_STORE_NAME, 'readwrite')
			const store = tx.objectStore(DOWNLOAD_HISTORY_STORE_NAME)
			const existing = await idbRequest<StoredHistoryEntry | undefined>(store.get(historyId))
			if (!existing || existing.status === 'downloaded' || existing.status === 'failed') {
				await idbTransaction(tx)
				return
			}
			existing.status = 'failed'
			existing.updatedDate = new Date().toISOString()
			await Promise.all([idbTransaction(tx), idbRequest(store.put(existing))])
		})())
	}

	async reconcileOrphanedActiveEntries(
		activeHistoryIds: ReadonlySet<number>,
	): Promise<number> {
		await this.flushPendingWrites()
		return this.trackWrite((async () => {
			const db = await this.openDatabase()
			const tx = db.transaction(DOWNLOAD_HISTORY_STORE_NAME, 'readwrite')
			const store = tx.objectStore(DOWNLOAD_HISTORY_STORE_NAME)
			const statusIndex = store.index(DOWNLOAD_HISTORY_INDEXES.byStatus)
			const nowIso = new Date().toISOString()
			let updated = 0

			for (const status of ['queued', 'downloading', 'paused'] as const) {
				for await (const cursor of idbCursorRequest(
					statusIndex.openCursor(status) as IDBRequest<IDBCursorWithValue | null>,
				)) {
					const row = cursor.value as StoredHistoryEntry
					if (row.imported || activeHistoryIds.has(row.id)) continue
					row.status = 'failed'
					row.updatedDate = nowIso
					cursor.update(row)
					updated++
				}
			}

			await idbTransaction(tx)
			return updated
		})())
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
		await this.flushPendingWrites()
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
		await this.flushPendingWrites()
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
		await this.flushPendingWrites()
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
