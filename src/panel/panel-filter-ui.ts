import { M } from "../util/webext/i18n.js"
import {
	PANEL_FILTER_HISTORY_KEY,
	clearFilterHistory,
	filterHistorySuggestions,
	normalizeFilterHistory,
	parseFilterKeywords,
	recordFilterHistory,
	removeFilterHistoryEntry,
} from "./panel-filter.js"

export interface PanelFilterElements {
	container: HTMLElement
	input: HTMLInputElement
	clearBtn: HTMLButtonElement
	historyToggleBtn: HTMLButtonElement
	historyPopover: HTMLElement
	historyList: HTMLElement
	historyClearBtn: HTMLButtonElement
}

export interface PanelFilterController {
	getQuery(): string
	getKeywords(): string[]
	isHistoryOpen(): boolean
	commitCurrentQuery(): Promise<void>
	clearFilter(): void
	openHistory(): void
	closeHistory(): void
	dispose(): void
	readonly ready: Promise<void>
}

export function getPanelFilterElements(root: Document = document): PanelFilterElements | null {
	const container = root.getElementById('task-filter')
	const input = root.getElementById('task-filter-input') as HTMLInputElement | null
	const clearBtn = root.getElementById('task-filter-clear') as HTMLButtonElement | null
	const historyToggleBtn = root.getElementById('task-filter-history-toggle') as HTMLButtonElement | null
	const historyPopover = root.getElementById('task-filter-history')
	const historyList = root.getElementById('task-filter-history-list')
	const historyClearBtn = root.getElementById('task-filter-history-clear') as HTMLButtonElement | null
	if (!container || !input || !clearBtn || !historyToggleBtn || !historyPopover || !historyList || !historyClearBtn) {
		return null
	}
	return { container, input, clearBtn, historyToggleBtn, historyPopover, historyList, historyClearBtn }
}

export function createPanelFilterController(
	elements: PanelFilterElements,
	onFilterChange: (keywords: string[]) => void
): PanelFilterController {
	const { container, input, clearBtn, historyToggleBtn, historyPopover, historyList, historyClearBtn } = elements

	let history: string[] = []
	let suggestions: string[] = []
	let activeIndex = -1
	let historyOpen = false

	const doc = input.ownerDocument || document

	function updateExpandedAttrs() {
		const expanded = historyOpen ? 'true' : 'false'
		input.setAttribute('aria-expanded', expanded)
		historyToggleBtn.setAttribute('aria-expanded', expanded)
	}

	function updateClearButton() {
		clearBtn.hidden = !input.value
	}

	function renderHistory() {
		suggestions = filterHistorySuggestions(history, input.value)
		if (activeIndex >= suggestions.length) activeIndex = suggestions.length - 1
		if (activeIndex < -1) activeIndex = -1

		historyList.textContent = ''
		for (let i = 0; i < suggestions.length; i++) {
			const entry = suggestions[i]
			const li = doc.createElement('li')
			li.className = 'task-filter-history-item'
			if (i === activeIndex) li.classList.add('active')
			li.setAttribute('role', 'option')
			li.setAttribute('aria-selected', i === activeIndex ? 'true' : 'false')
			li.dataset.query = entry

			const text = doc.createElement('span')
			text.className = 'task-filter-history-text'
			text.textContent = entry

			const removeBtn = doc.createElement('button')
			removeBtn.type = 'button'
			removeBtn.className = 'task-filter-history-remove'
			removeBtn.textContent = '×'
			removeBtn.title = M.removeFilterHistoryItem
			removeBtn.setAttribute('aria-label', M.removeFilterHistoryItem)
			removeBtn.addEventListener('mousedown', event => {
				event.preventDefault()
			})
			removeBtn.addEventListener('click', event => {
				event.stopPropagation()
				void persistHistory(removeFilterHistoryEntry(history, entry))
			})

			li.addEventListener('mousedown', event => {
				event.preventDefault()
			})
			li.addEventListener('click', () => {
				applyQuery(entry, true)
			})

			li.appendChild(text)
			li.appendChild(removeBtn)
			historyList.appendChild(li)
		}

		historyClearBtn.hidden = history.length === 0
	}

	function openHistory() {
		suggestions = filterHistorySuggestions(history, input.value)
		if (!suggestions.length) {
			closeHistory()
			return
		}
		historyOpen = true
		historyPopover.hidden = false
		activeIndex = -1
		renderHistory()
		updateExpandedAttrs()
	}

	function closeHistory() {
		if (!historyOpen && historyPopover.hidden) return
		historyOpen = false
		activeIndex = -1
		historyPopover.hidden = true
		updateExpandedAttrs()
	}

	async function persistHistory(next: string[]) {
		history = next
		await browser.storage.local.set({ [PANEL_FILTER_HISTORY_KEY]: history })
		if (historyOpen) {
			if (!filterHistorySuggestions(history, input.value).length) {
				closeHistory()
			} else {
				renderHistory()
			}
		}
	}

	async function commitCurrentQuery() {
		const trimmed = input.value.trim()
		if (!trimmed) return
		const next = recordFilterHistory(history, trimmed)
		await persistHistory(next)
	}

	function emitFilter() {
		updateClearButton()
		onFilterChange(parseFilterKeywords(input.value))
	}

	function applyQuery(query: string, commit: boolean) {
		input.value = query
		emitFilter()
		closeHistory()
		if (commit) {
			void commitCurrentQuery()
		}
	}

	function clearFilter() {
		input.value = ''
		activeIndex = -1
		emitFilter()
		if (historyOpen) {
			renderHistory()
		}
	}

	function handleInput() {
		emitFilter()
		if (historyOpen) {
			suggestions = filterHistorySuggestions(history, input.value)
			if (!suggestions.length) {
				closeHistory()
			} else {
				activeIndex = -1
				renderHistory()
			}
		}
	}

	function handleFocus() {
		if (history.length > 0) {
			openHistory()
		}
	}

	function handleBlur() {
		void commitCurrentQuery()
		closeHistory()
	}

	function handleKeydown(event: KeyboardEvent) {
		if (event.key === 'ArrowDown') {
			event.preventDefault()
			if (!historyOpen) {
				openHistory()
				if (historyOpen && suggestions.length > 0) {
					activeIndex = 0
					renderHistory()
				}
				return
			}
			if (!suggestions.length) return
			activeIndex = (activeIndex + 1) % suggestions.length
			renderHistory()
		} else if (event.key === 'ArrowUp') {
			event.preventDefault()
			if (!historyOpen) {
				openHistory()
				if (historyOpen && suggestions.length > 0) {
					activeIndex = suggestions.length - 1
					renderHistory()
				}
				return
			}
			if (!suggestions.length) return
			activeIndex = activeIndex <= 0 ? suggestions.length - 1 : activeIndex - 1
			renderHistory()
		} else if (event.key === 'Enter') {
			if (historyOpen && activeIndex >= 0 && activeIndex < suggestions.length) {
				event.preventDefault()
				applyQuery(suggestions[activeIndex], true)
			} else {
				void commitCurrentQuery()
				closeHistory()
			}
		} else if (event.key === 'Escape') {
			if (historyOpen) {
				event.preventDefault()
				event.stopPropagation()
				closeHistory()
			} else if (input.value) {
				event.preventDefault()
				event.stopPropagation()
				clearFilter()
			}
		}
	}

	function handleClearMouseDown(event: MouseEvent) {
		event.preventDefault()
	}

	function handleClearClick() {
		clearFilter()
		input.focus()
	}

	function handleToggleMouseDown(event: MouseEvent) {
		event.preventDefault()
	}

	function handleToggleClick() {
		if (historyOpen) {
			closeHistory()
		} else {
			openHistory()
			input.focus()
		}
	}

	function handleHistoryClearMouseDown(event: MouseEvent) {
		event.preventDefault()
	}

	function handleHistoryClearClick() {
		void persistHistory(clearFilterHistory())
		closeHistory()
	}

	function handleDocumentMouseDown(event: MouseEvent) {
		const target = event.target as Node | null
		if (historyOpen && target && !container.contains(target)) {
			closeHistory()
		}
	}

	function handleStorageChanged(
		changes: Record<string, browser.storage.StorageChange>,
		areaName: string
	) {
		if (areaName !== 'local' || !(PANEL_FILTER_HISTORY_KEY in changes)) return
		history = normalizeFilterHistory(changes[PANEL_FILTER_HISTORY_KEY].newValue)
		if (historyOpen) {
			if (!filterHistorySuggestions(history, input.value).length) {
				closeHistory()
			} else {
				renderHistory()
			}
		}
	}

	// Always start with an empty filter so saved queries do not silently hide tasks
	input.value = ''
	updateClearButton()
	updateExpandedAttrs()

	input.addEventListener('input', handleInput)
	input.addEventListener('focus', handleFocus)
	input.addEventListener('blur', handleBlur)
	input.addEventListener('keydown', handleKeydown)
	clearBtn.addEventListener('mousedown', handleClearMouseDown)
	clearBtn.addEventListener('click', handleClearClick)
	historyToggleBtn.addEventListener('mousedown', handleToggleMouseDown)
	historyToggleBtn.addEventListener('click', handleToggleClick)
	historyClearBtn.addEventListener('mousedown', handleHistoryClearMouseDown)
	historyClearBtn.addEventListener('click', handleHistoryClearClick)
	doc.addEventListener('mousedown', handleDocumentMouseDown)
	browser.storage.onChanged.addListener(handleStorageChanged)

	const ready = browser.storage.local.get(PANEL_FILTER_HISTORY_KEY).then(result => {
		history = normalizeFilterHistory(result[PANEL_FILTER_HISTORY_KEY])
	})

	return {
		getQuery: () => input.value,
		getKeywords: () => parseFilterKeywords(input.value),
		isHistoryOpen: () => historyOpen,
		commitCurrentQuery,
		clearFilter,
		openHistory,
		closeHistory,
		ready,
		dispose() {
			input.removeEventListener('input', handleInput)
			input.removeEventListener('focus', handleFocus)
			input.removeEventListener('blur', handleBlur)
			input.removeEventListener('keydown', handleKeydown)
			clearBtn.removeEventListener('mousedown', handleClearMouseDown)
			clearBtn.removeEventListener('click', handleClearClick)
			historyToggleBtn.removeEventListener('mousedown', handleToggleMouseDown)
			historyToggleBtn.removeEventListener('click', handleToggleClick)
			historyClearBtn.removeEventListener('mousedown', handleHistoryClearMouseDown)
			historyClearBtn.removeEventListener('click', handleHistoryClearClick)
			doc.removeEventListener('mousedown', handleDocumentMouseDown)
			browser.storage.onChanged.removeListener(handleStorageChanged)
		},
	}
}
