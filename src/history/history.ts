import { backgroundRemote, formatSize, isValidProtocolURL } from '../common/common.js'
import {
	DownloadHistoryDuplicateFilter,
	DownloadHistoryEntry,
	DownloadHistoryImportSummary,
	DownloadHistoryQuery,
	DownloadHistoryQueryResult,
	DownloadHistorySourceFilter,
	DownloadHistoryStatus,
	serializeHistoryCsv,
} from '../common/download-history.js'
import { applyI18n, applyI18nAttr, M } from '../util/webext/i18n.js'

export const HISTORY_PAGE_SIZE = 100

export interface HistoryPageBackend {
	queryDownloadHistory(query?: DownloadHistoryQuery): Promise<DownloadHistoryQueryResult | undefined>
	getDownloadHistoryByIds(ids: number[]): Promise<DownloadHistoryEntry[] | undefined>
	deleteDownloadHistoryItems(ids: number[]): Promise<number | undefined>
	clearDownloadHistory(): Promise<void>
	importDownloadHistoryCsv(csvText: string): Promise<DownloadHistoryImportSummary | undefined>
}

export interface HistoryPageOptions {
	backend?: HistoryPageBackend
	confirm?: (message: string) => boolean
	downloadCsv?: (filename: string, csvText: string) => void
	searchDebounceMs?: number
}

const STATUS_LABEL_KEYS: Record<DownloadHistoryStatus, keyof I18nMessages> = {
	downloaded: 'historyStatusDownloaded',
	queued: 'historyStatusQueued',
	downloading: 'historyStatusDownloading',
	paused: 'historyStatusPaused',
	failed: 'historyStatusFailed',
}

export function formatHistoryDate(iso: string | null): string {
	if (!iso) return ''
	const date = new Date(iso)
	if (Number.isNaN(date.getTime())) return iso
	return date.toLocaleString()
}

export function getHistoryExportFilename(date = new Date()): string {
	const y = date.getFullYear()
	const m = String(date.getMonth() + 1).padStart(2, '0')
	const d = String(date.getDate()).padStart(2, '0')
	return `download-history-${y}-${m}-${d}.csv`
}

export function defaultDownloadCsv(filename: string, csvText: string): void {
	const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' })
	const url = URL.createObjectURL(blob)
	const link = document.createElement('a')
	link.href = url
	link.download = filename
	document.body.appendChild(link)
	link.click()
	link.remove()
	setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function buildHistoryQuery(
	controls: {
		searchInput: HTMLInputElement
		statusSelect: HTMLSelectElement
		sourceSelect: HTMLSelectElement
		duplicatesSelect: HTMLSelectElement
	},
	page: number,
	pageSize = HISTORY_PAGE_SIZE,
): DownloadHistoryQuery {
	const rawStatus = controls.statusSelect.value
	const status: DownloadHistoryStatus | 'all' =
		rawStatus === 'downloaded' ||
		rawStatus === 'queued' ||
		rawStatus === 'downloading' ||
		rawStatus === 'paused' ||
		rawStatus === 'failed'
			? rawStatus
			: 'all'

	const rawSource = controls.sourceSelect.value
	const source: DownloadHistorySourceFilter =
		rawSource === 'native' || rawSource === 'imported' ? rawSource : 'all'

	const rawDuplicates = controls.duplicatesSelect.value
	const duplicates: DownloadHistoryDuplicateFilter =
		rawDuplicates === 'deduplicated' || rawDuplicates === 'duplicates'
			? rawDuplicates
			: 'all'

	return {
		search: controls.searchInput.value.trim(),
		status,
		source,
		duplicates,
		offset: Math.max(0, page) * pageSize,
		limit: pageSize,
	}
}

export async function initHistoryPage(options: HistoryPageOptions = {}) {
	applyI18n()
	applyI18nAttr('placeholder')
	applyI18nAttr('title')

	const backend: HistoryPageBackend = options.backend ?? backgroundRemote
	const confirmFn = options.confirm ?? ((msg: string) => confirm(msg))
	const downloadCsv = options.downloadCsv ?? defaultDownloadCsv
	const searchDebounceMs = options.searchDebounceMs ?? 150

	const searchInput = document.getElementById('history-search') as HTMLInputElement
	const statusSelect = document.getElementById('history-status-filter') as HTMLSelectElement
	const sourceSelect = document.getElementById('history-source-filter') as HTMLSelectElement
	const duplicatesSelect = document.getElementById('history-duplicates-filter') as HTMLSelectElement
	const exportButton = document.getElementById('history-export-csv') as HTMLButtonElement
	const importButton = document.getElementById('history-import-csv') as HTMLButtonElement
	const importFileInput = document.getElementById('history-import-file') as HTMLInputElement
	const deleteFilteredButton = document.getElementById('history-delete-filtered') as HTMLButtonElement
	const clearAllButton = document.getElementById('history-clear-all') as HTMLButtonElement
	const statusBanner = document.getElementById('history-status-banner') as HTMLElement
	const countSummary = document.getElementById('history-count-summary') as HTMLElement
	const tableBody = document.getElementById('history-table-body') as HTMLElement
	const emptyState = document.getElementById('history-empty') as HTMLElement
	const prevPageButton = document.getElementById('history-prev-page') as HTMLButtonElement
	const nextPageButton = document.getElementById('history-next-page') as HTMLButtonElement
	const pageInfo = document.getElementById('history-page-info') as HTMLElement

	let currentPage = 0
	let lastResult: DownloadHistoryQueryResult = { items: [], total: 0, allIds: [] }
	let searchTimer: ReturnType<typeof setTimeout> | undefined
	let activeRequestId = 0

	const showBanner = (message: string, isError = false) => {
		statusBanner.textContent = message
		statusBanner.classList.toggle('is-error', isError)
		statusBanner.hidden = !message
	}

	const renderRows = (items: readonly DownloadHistoryEntry[]) => {
		tableBody.textContent = ''
		for (const entry of items) {
			const tr = document.createElement('tr')

			const filenameTd = document.createElement('td')
			filenameTd.className = 'col-filename'
			filenameTd.textContent = entry.filename || entry.host || ''
			tr.appendChild(filenameTd)

			const urlTd = document.createElement('td')
			urlTd.className = 'col-url'
			if (isValidProtocolURL(entry.url)) {
				const link = document.createElement('a')
				link.href = entry.url
				link.target = '_blank'
				link.rel = 'noopener noreferrer'
				link.textContent = entry.url
				urlTd.appendChild(link)
			} else {
				urlTd.textContent = entry.url
			}
			tr.appendChild(urlTd)

			const statusTd = document.createElement('td')
			const badge = document.createElement('span')
			badge.className = 'history-status-badge'
			badge.dataset.status = entry.status
			badge.textContent = M[STATUS_LABEL_KEYS[entry.status]] || entry.status
			statusTd.appendChild(badge)
			tr.appendChild(statusTd)

			const sizeTd = document.createElement('td')
			sizeTd.className = 'col-size'
			sizeTd.textContent = entry.totalSize !== null
				? formatSize(entry.totalSize) + M.byteSymbol
				: '—'
			tr.appendChild(sizeTd)

			const sourceTd = document.createElement('td')
			sourceTd.textContent = entry.imported ? M.historySourceImported : M.historySourceNative
			tr.appendChild(sourceTd)

			const updatedTd = document.createElement('td')
			updatedTd.className = 'col-updated'
			updatedTd.textContent = formatHistoryDate(entry.completedDate || entry.updatedDate)
			tr.appendChild(updatedTd)

			const actionsTd = document.createElement('td')
			actionsTd.className = 'col-actions'
			const deleteBtn = document.createElement('button')
			deleteBtn.type = 'button'
			deleteBtn.className = 'dialog-button history-row-delete'
			deleteBtn.dataset.id = String(entry.id)
			deleteBtn.textContent = M.historyDelete
			deleteBtn.addEventListener('click', () => {
				if (!confirmFn(M.historyConfirmDeleteOne)) return
				void backend.deleteDownloadHistoryItems([entry.id]).then(() => refresh())
			})
			actionsTd.appendChild(deleteBtn)
			tr.appendChild(actionsTd)

			tableBody.appendChild(tr)
		}
	}

	const invalidateFilteredActions = () => {
		deleteFilteredButton.disabled = exportButton.disabled = true
		return ++activeRequestId
	}

	const refresh = async (resetPage = false) => {
		if (searchTimer !== undefined) {
			clearTimeout(searchTimer)
			searchTimer = undefined
		}
		if (resetPage) currentPage = 0
		const reqId = invalidateFilteredActions()
		const query = buildHistoryQuery(
			{ searchInput, statusSelect, sourceSelect, duplicatesSelect },
			currentPage,
		)
		const result = (await backend.queryDownloadHistory(query)) ?? {
			items: [],
			total: 0,
			allIds: [],
		}
		if (reqId !== activeRequestId) return

		const totalPages = Math.max(1, Math.ceil(result.total / HISTORY_PAGE_SIZE))
		if (currentPage >= totalPages) {
			currentPage = totalPages - 1
			const clamped = await backend.queryDownloadHistory({
				...query,
				offset: currentPage * HISTORY_PAGE_SIZE,
			})
			if (reqId !== activeRequestId) return
			lastResult = clamped ?? { items: [], total: 0, allIds: [] }
		} else {
			lastResult = result
		}

		renderRows(lastResult.items)
		emptyState.hidden = lastResult.items.length > 0
		countSummary.textContent = M('historyCountSummary', lastResult.items.length, lastResult.total)
		const pageCount = Math.max(1, Math.ceil(lastResult.total / HISTORY_PAGE_SIZE))
		pageInfo.textContent = M('historyPageInfo', currentPage + 1, pageCount)
		prevPageButton.disabled = currentPage <= 0
		nextPageButton.disabled = currentPage + 1 >= pageCount
		deleteFilteredButton.disabled = lastResult.allIds.length === 0
		exportButton.disabled = lastResult.allIds.length === 0
	}

	searchInput.addEventListener('input', () => {
		if (searchTimer !== undefined) clearTimeout(searchTimer)
		if (searchDebounceMs <= 0) {
			void refresh(true)
			return
		}
		invalidateFilteredActions()
		searchTimer = setTimeout(() => {
			searchTimer = undefined
			void refresh(true)
		}, searchDebounceMs)
	})
	statusSelect.addEventListener('change', () => { void refresh(true) })
	sourceSelect.addEventListener('change', () => { void refresh(true) })
	duplicatesSelect.addEventListener('change', () => { void refresh(true) })

	prevPageButton.addEventListener('click', () => {
		if (currentPage > 0) {
			currentPage--
			void refresh()
		}
	})
	nextPageButton.addEventListener('click', () => {
		const pageCount = Math.max(1, Math.ceil(lastResult.total / HISTORY_PAGE_SIZE))
		if (currentPage + 1 < pageCount) {
			currentPage++
			void refresh()
		}
	})

	const exportFiltered = async () => {
		if (exportButton.disabled) return
		const ids = lastResult.allIds
		if (!ids.length) return
		const fetched = (await backend.getDownloadHistoryByIds(ids)) ?? []
		const byId = new Map(fetched.map(entry => [entry.id, entry]))
		const ordered: DownloadHistoryEntry[] = []
		for (const id of ids) {
			const entry = byId.get(id)
			if (entry) ordered.push(entry)
		}
		const csv = serializeHistoryCsv(ordered)
		downloadCsv(getHistoryExportFilename(), csv)
		showBanner(M('historyExportedSummary', ordered.length))
	}
	exportButton.addEventListener('click', () => { void exportFiltered() })

	const importCsvText = async (csvText: string) => {
		const summary = await backend.importDownloadHistoryCsv(csvText)
		if (!summary) {
			showBanner(M.e_unknownError, true)
			return
		}
		showBanner(M('historyImportSummary', summary.imported, summary.skippedDuplicates, summary.invalid))
		await refresh(true)
	}
	importButton.addEventListener('click', () => { importFileInput.click() })
	importFileInput.addEventListener('change', () => {
		const file = importFileInput.files?.[0]
		importFileInput.value = ''
		if (!file) return
		void file.text().then(
			text => importCsvText(text),
			error => {
				showBanner(error instanceof Error ? error.message : String(error), true)
			},
		)
	})

	deleteFilteredButton.addEventListener('click', () => {
		if (deleteFilteredButton.disabled) return
		const ids = lastResult.allIds
		if (!ids.length) return
		if (!confirmFn(M('historyConfirmDeleteFiltered', ids.length))) return
		void backend.deleteDownloadHistoryItems(ids).then(() => refresh(true))
	})

	clearAllButton.addEventListener('click', () => {
		if (!confirmFn(M.historyConfirmClearAll)) return
		void backend.clearDownloadHistory().then(() => refresh(true))
	})

	await refresh(true)

	return {
		refresh,
		exportFiltered,
		importCsvText,
		getLastResult: () => lastResult,
	}
}

if (typeof document !== 'undefined' &&
	typeof document.getElementById === 'function' &&
	document.getElementById('history-table-body')) {
	void initHistoryPage()
}
