import { getURLMatchingKey, isValidProtocolURL } from './common.js'
import type { DownloadState } from './task-data.js'

export type DownloadHistoryStatus =
	| 'downloaded'
	| 'queued'
	| 'downloading'
	| 'paused'
	| 'failed'

export const DOWNLOAD_HISTORY_STATUSES: readonly DownloadHistoryStatus[] = [
	'downloaded',
	'queued',
	'downloading',
	'paused',
	'failed',
]

export const BLOCKING_HISTORY_STATUSES = [
	'downloaded',
	'queued',
	'downloading',
	'paused',
] as const

export interface BlockingHistoryMatches {
	statuses: readonly DownloadHistoryStatus[]
	downloadedKeys: readonly string[]
}

export function isBlockingHistoryStatus(status: DownloadHistoryStatus): boolean {
	return status !== 'failed'
}

export const DOWNLOAD_HISTORY_CSV_COLUMNS = [
	'url',
	'filename',
	'status',
	'totalSize',
	'createdDate',
	'updatedDate',
	'completedDate',
	'referrer',
	'imported',
	'importDate',
] as const

export type DownloadHistorySourceFilter = 'all' | 'native' | 'imported'
export type DownloadHistoryDuplicateFilter = 'all' | 'deduplicated' | 'duplicates'

export interface DownloadHistoryEntry {
	id: number
	urlKey: string
	normalizedUrlKey?: string
	url: string
	finalUrlKey?: string | null
	normalizedFinalUrlKey?: string | null
	finalUrl?: string | null
	host: string
	filename: string
	status: DownloadHistoryStatus
	totalSize: number | null
	createdDate: string
	updatedDate: string
	completedDate: string | null
	referrer: string | null
	imported: boolean
	importDate: string | null
}

export type DownloadHistoryRecordInput = Omit<DownloadHistoryEntry, 'id'>

export interface DownloadHistoryQuery {
	search?: string
	status?: DownloadHistoryStatus | 'all'
	source?: DownloadHistorySourceFilter
	duplicates?: DownloadHistoryDuplicateFilter
	offset?: number
	limit?: number
}

export interface DownloadHistoryQueryResult {
	items: DownloadHistoryEntry[]
	total: number
	allIds: number[]
}

export interface DownloadHistoryImportSummary {
	imported: number
	skippedDuplicates: number
	invalid: number
}

export interface ParsedHistoryCsv {
	records: DownloadHistoryRecordInput[]
	invalid: number
}

export function mapTaskStateToHistoryStatus(state: DownloadState): DownloadHistoryStatus {
	if (state === 'completed') return 'downloaded'
	if (state === 'saving') return 'downloading'
	return state
}

export function normalizeHistoryStatus(
	raw: string | undefined | null,
): DownloadHistoryStatus | undefined {
	if (typeof raw !== 'string') return undefined
	const value = raw.trim().toLowerCase()
	if (!value) return undefined
	if (value === 'completed') return 'downloaded'
	if ((DOWNLOAD_HISTORY_STATUSES as readonly string[]).includes(value)) {
		return value as DownloadHistoryStatus
	}
	return undefined
}

export function getHistoryHostFromUrlKey(urlKey: string): string {
	try {
		return new URL(urlKey).hostname.toLowerCase()
	} catch {
		return ''
	}
}

export function getHistoryImportDedupeKey(record: {
	urlKey: string
	status: DownloadHistoryStatus
	completedDate: string | null
}): string {
	return `${record.urlKey}\0${record.status}\0${record.completedDate || ''}`
}

function compareEntriesNewestFirst(a: DownloadHistoryEntry, b: DownloadHistoryEntry): number {
	if (a.updatedDate !== b.updatedDate) {
		return a.updatedDate > b.updatedDate ? -1 : 1
	}
	return b.id - a.id
}

function compareCanonicalPreference(a: DownloadHistoryEntry, b: DownloadHistoryEntry): number {
	const aDownloaded = a.status === 'downloaded'
	const bDownloaded = b.status === 'downloaded'
	if (aDownloaded !== bDownloaded) return aDownloaded ? -1 : 1
	if (aDownloaded && bDownloaded) {
		const aCompleted = a.completedDate || a.updatedDate
		const bCompleted = b.completedDate || b.updatedDate
		if (aCompleted !== bCompleted) return aCompleted > bCompleted ? -1 : 1
	}
	return compareEntriesNewestFirst(a, b)
}

export function deduplicateHistoryEntries(
	entries: readonly DownloadHistoryEntry[],
): DownloadHistoryEntry[] {
	const bestByUrlKey = new Map<string, DownloadHistoryEntry>()
	for (const entry of entries) {
		const existing = bestByUrlKey.get(entry.urlKey)
		if (!existing || compareCanonicalPreference(entry, existing) < 0) {
			bestByUrlKey.set(entry.urlKey, entry)
		}
	}
	return Array.from(bestByUrlKey.values()).sort(compareEntriesNewestFirst)
}

export function filterDuplicateUrlEntries(
	entries: readonly DownloadHistoryEntry[],
	urlCounts?: ReadonlyMap<string, number>,
): DownloadHistoryEntry[] {
	let counts = urlCounts
	if (!counts) {
		const computed = new Map<string, number>()
		for (const entry of entries) {
			computed.set(entry.urlKey, (computed.get(entry.urlKey) ?? 0) + 1)
		}
		counts = computed
	}
	return entries
		.filter(entry => (counts!.get(entry.urlKey) ?? 0) > 1)
		.sort(compareEntriesNewestFirst)
}

export function matchesHistorySearch(
	entry: DownloadHistoryEntry,
	normalizedQuery: string,
): boolean {
	if (!normalizedQuery) return true
	return (
		entry.url.toLowerCase().includes(normalizedQuery) ||
		(entry.finalUrl ? entry.finalUrl.toLowerCase().includes(normalizedQuery) : false) ||
		entry.host.toLowerCase().includes(normalizedQuery) ||
		entry.filename.toLowerCase().includes(normalizedQuery)
	)
}

export function applyHistoryFilters(
	entries: readonly DownloadHistoryEntry[],
	query: DownloadHistoryQuery = {},
	globalUrlCounts?: ReadonlyMap<string, number>,
): DownloadHistoryEntry[] {
	const search = (query.search || '').trim().toLowerCase()
	const status = query.status && query.status !== 'all' ? query.status : undefined
	const source = query.source && query.source !== 'all' ? query.source : undefined
	const duplicates = query.duplicates || 'all'

	let filtered = entries.filter(entry => {
		if (status && entry.status !== status) return false
		if (source === 'imported' && !entry.imported) return false
		if (source === 'native' && entry.imported) return false
		if (search && !matchesHistorySearch(entry, search)) return false
		return true
	})

	if (duplicates === 'deduplicated') {
		filtered = deduplicateHistoryEntries(filtered)
	} else if (duplicates === 'duplicates') {
		filtered = filterDuplicateUrlEntries(filtered, globalUrlCounts)
	} else {
		filtered = filtered.slice().sort(compareEntriesNewestFirst)
	}

	return filtered
}

export function escapeCsvField(value: string): string {
	if (/[",\r\n]/.test(value)) {
		return `"${value.replace(/"/g, '""')}"`
	}
	return value
}

export function serializeHistoryCsv(entries: readonly DownloadHistoryEntry[]): string {
	const lines: string[] = [DOWNLOAD_HISTORY_CSV_COLUMNS.join(',')]
	for (const entry of entries) {
		const row = [
			entry.url,
			entry.filename,
			entry.status,
			entry.totalSize === null ? '' : String(entry.totalSize),
			entry.createdDate,
			entry.updatedDate,
			entry.completedDate ?? '',
			entry.referrer ?? '',
			entry.imported ? 'true' : 'false',
			entry.importDate ?? '',
		]
		lines.push(row.map(escapeCsvField).join(','))
	}
	return lines.join('\r\n') + '\r\n'
}

export function parseCsvRows(csvText: string): string[][] {
	const input = csvText.startsWith('\uFEFF') ? csvText.slice(1) : csvText
	const rows: string[][] = []
	let row: string[] = []
	let field = ''
	let inQuotes = false
	let hasFieldContent = false

	for (let i = 0; i < input.length; i++) {
		const ch = input[i]
		if (inQuotes) {
			if (ch === '"') {
				if (input[i + 1] === '"') {
					field += '"'
					i++
				} else {
					inQuotes = false
				}
			} else {
				field += ch
			}
			continue
		}

		if (ch === '"' && !hasFieldContent && field === '') {
			inQuotes = true
			hasFieldContent = true
		} else if (ch === ',') {
			row.push(field)
			field = ''
			hasFieldContent = false
		} else if (ch === '\r' || ch === '\n') {
			if (ch === '\r' && input[i + 1] === '\n') i++
			row.push(field)
			rows.push(row)
			row = []
			field = ''
			hasFieldContent = false
		} else {
			field += ch
			hasFieldContent = true
		}
	}

	if (inQuotes || hasFieldContent || field !== '' || row.length > 0) {
		row.push(field)
		rows.push(row)
	}

	return rows.filter(r => r.some(cell => cell.trim() !== ''))
}

function normalizeIsoDate(raw: string | undefined): string | null {
	if (!raw) return null
	const trimmed = raw.trim()
	if (!trimmed) return null
	const parsed = new Date(trimmed)
	if (Number.isNaN(parsed.getTime())) return null
	return parsed.toISOString()
}

function normalizeTotalSize(raw: string | undefined): number | null {
	if (!raw) return null
	const trimmed = raw.trim()
	if (!trimmed) return null
	const num = Number(trimmed)
	if (!Number.isFinite(num) || num < 0) return null
	return Math.floor(num)
}

export function parseHistoryCsv(
	csvText: string,
	importTimestamp = new Date().toISOString(),
): ParsedHistoryCsv {
	const rows = parseCsvRows(csvText)
	if (!rows.length) return { records: [], invalid: 0 }

	const header = rows[0].map(col => col.trim().toLowerCase())
	const urlIndex = header.indexOf('url')
	const dataRows = rows.slice(1)
	if (urlIndex === -1) {
		return { records: [], invalid: dataRows.length }
	}

	const colIndex = (name: string) => header.indexOf(name.toLowerCase())
	const filenameIdx = colIndex('filename')
	const statusIdx = colIndex('status')
	const totalSizeIdx = colIndex('totalSize')
	const createdDateIdx = colIndex('createdDate')
	const updatedDateIdx = colIndex('updatedDate')
	const completedDateIdx = colIndex('completedDate')
	const referrerIdx = colIndex('referrer')

	const records: DownloadHistoryRecordInput[] = []
	let invalid = 0

	for (const row of dataRows) {
		const rawUrl = (row[urlIndex] ?? '').trim()
		const urlKey = getURLMatchingKey(rawUrl)
		if (!urlKey) {
			invalid++
			continue
		}
		const normalizedUrlKey = getURLMatchingKey(rawUrl, { normalizeRepeatedQuery: true }) ?? urlKey

		const status = normalizeHistoryStatus(statusIdx !== -1 ? row[statusIdx] : undefined) ?? 'downloaded'
		const rawFilename = filenameIdx !== -1 ? (row[filenameIdx] ?? '').trim() : ''
		const totalSize = totalSizeIdx !== -1 ? normalizeTotalSize(row[totalSizeIdx]) : null
		const createdDate = (createdDateIdx !== -1 ? normalizeIsoDate(row[createdDateIdx]) : null) ?? importTimestamp
		const updatedDate = (updatedDateIdx !== -1 ? normalizeIsoDate(row[updatedDateIdx]) : null) ?? createdDate
		const completedDate = completedDateIdx !== -1 ? normalizeIsoDate(row[completedDateIdx]) : null
		const rawReferrer = referrerIdx !== -1 ? (row[referrerIdx] ?? '').trim() : ''
		const referrer = isValidProtocolURL(rawReferrer) ? rawReferrer : null

		records.push({
			urlKey,
			normalizedUrlKey,
			url: rawUrl,
			host: getHistoryHostFromUrlKey(urlKey),
			filename: rawFilename,
			status,
			totalSize,
			createdDate,
			updatedDate,
			completedDate,
			referrer,
			imported: true,
			importDate: importTimestamp,
		})
	}

	return { records, invalid }
}
