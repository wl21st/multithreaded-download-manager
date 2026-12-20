import { backgroundRemote } from '../common/common.js'
import { M } from '../util/webext/i18n.js'
import {
	PANEL_FILTER_HISTORY_KEY,
	PanelFilterHistoryChange,
	filterHistorySuggestions,
	normalizeFilterHistory,
	parseFilterKeywords,
} from './panel-filter.js'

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
	let historyChangedDuringLoad = false

	const doc = input.ownerDocument || document

	function updateExpandedAttrs() {
		const expanded = historyOpen ? 'true' : 'false'
		input.setAttribute('aria-expanded', expanded)
		historyToggleBtn.setAttribute('aria-expanded', expanded)
	}

	function updateClearButton() {
		clearBtn.hidden = !input.value
	}

	function updateActiveHistoryItem() {
		const activeItem = historyList.children[activeIndex]
		for (const item of historyList.children) {
			const active = item === activeItem
			item.classList.toggle('active', active)
			item.setAttribute('aria-selected', String(active))
		}
		if (activeItem) {
			input.setAttribute('aria-activedescendant', activeItem.id)
			activeItem.scrollIntoView({ block: 'nearest' })
		} else {
			input.removeAttribute('aria-activedescendant')
		}
	}

	function renderHistory() {
		const focusedItem = doc.activeElement?.closest<HTMLElement>('.task-filter-history-item')
		const focusedQuery = focusedItem?.dataset.query
		const focusedIndex = focusedItem ? Array.from(historyList.children).indexOf(focusedItem) : -1
		const activeQuery = suggestions[activeIndex]
		suggestions = filterHistorySuggestions(history, input.value)
		activeIndex = activeQuery === undefined ? -1 : suggestions.indexOf(activeQuery)
		let nextFocusIndex = focusedQuery === undefined ? -1 : suggestions.indexOf(focusedQuery)
		if (nextFocusIndex === -1) nextFocusIndex = Math.min(focusedIndex, suggestions.length - 1)
		let nextFocus: HTMLButtonElement | undefined

		historyList.textContent = ''
		for (let i = 0; i < suggestions.length; i++) {
			const entry = suggestions[i]
			const li = doc.createElement('li')
			li.id = `task-filter-history-option-${i}`
			li.className = 'task-filter-history-item'
			li.setAttribute('role', 'option')
			li.dataset.query = entry

			const text = doc.createElement('span')
			text.className = 'task-filter-history-text'
			text.textContent = entry

			const removeBtn = doc.createElement('button')
			removeBtn.type = 'button'
			removeBtn.className = 'task-filter-history-remove'
			removeBtn.textContent = '×'
			removeBtn.title = M.removeFilterHistoryItem
			removeBtn.setAttribute('aria-label', `${M.removeFilterHistoryItem}: ${entry}`)
			removeBtn.addEventListener('mousedown', event => {
				event.preventDefault()
			})
			removeBtn.addEventListener('click', event => {
				event.stopPropagation()
				void persistHistory({ type: 'remove', query: entry })
			})

			li.addEventListener('mousedown', event => {
				event.preventDefault()
			})
			li.addEventListener('click', () => {
				applyQuery(entry)
			})

			li.appendChild(text)
			li.appendChild(removeBtn)
			historyList.appendChild(li)
			if (i === nextFocusIndex) nextFocus = removeBtn
		}

		historyClearBtn.hidden = history.length === 0
		updateActiveHistoryItem()
		nextFocus?.focus()
	}

	function openHistory() {
		if (!filterHistorySuggestions(history, input.value).length) {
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
		if (historyPopover.contains(doc.activeElement)) historyToggleBtn.focus()
		historyPopover.hidden = true
		input.removeAttribute('aria-activedescendant')
		updateExpandedAttrs()
	}

	async function persistHistory(change: PanelFilterHistoryChange) {
		try {
			await backgroundRemote.changePanelFilterHistory(change)
		} catch (error) {
			console.error('Failed to update panel filter history:', error)
		}
	}

	async function commitCurrentQuery() {
		const query = input.value.trim()
		if (query) await persistHistory({ type: 'record', query })
	}

	function emitFilter() {
		updateClearButton()
		onFilterChange(parseFilterKeywords(input.value))
	}

	function applyQuery(query: string) {
		input.value = query
		emitFilter()
		closeHistory()
		void commitCurrentQuery()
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

	function handleBlur(event: FocusEvent) {
		if (!container.contains(event.relatedTarget as Node | null)) void commitCurrentQuery()
	}

	function handleFocusOut(event: FocusEvent) {
		if (!container.contains(event.relatedTarget as Node | null)) closeHistory()
	}

	function handleEscape(event: KeyboardEvent) {
		if (event.key !== 'Escape' || event.isComposing) return
		if (historyOpen) {
			event.preventDefault()
			event.stopPropagation()
			closeHistory()
		} else if (event.target === input && input.value) {
			event.preventDefault()
			event.stopPropagation()
			clearFilter()
		}
	}

	function handleKeydown(event: KeyboardEvent) {
		if (event.isComposing) return
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			if (!historyOpen) openHistory()
			if (!historyOpen) return
			event.preventDefault()
			if (event.key === 'ArrowDown') {
				activeIndex = (activeIndex + 1) % suggestions.length
			} else {
				activeIndex = activeIndex <= 0 ? suggestions.length - 1 : activeIndex - 1
			}
			updateActiveHistoryItem()
		} else if (event.key === 'Enter') {
			if (historyOpen && activeIndex >= 0) {
				event.preventDefault()
				applyQuery(suggestions[activeIndex])
			} else {
				void commitCurrentQuery()
				closeHistory()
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
			if (!container.contains(doc.activeElement)) input.focus()
		}
	}

	function handleHistoryClearMouseDown(event: MouseEvent) {
		event.preventDefault()
	}

	function handleHistoryClearClick() {
		void persistHistory({ type: 'clear' })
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
		historyChangedDuringLoad = true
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
	container.addEventListener('keydown', handleEscape)
	container.addEventListener('focusout', handleFocusOut)
	clearBtn.addEventListener('mousedown', handleClearMouseDown)
	clearBtn.addEventListener('click', handleClearClick)
	historyToggleBtn.addEventListener('mousedown', handleToggleMouseDown)
	historyToggleBtn.addEventListener('click', handleToggleClick)
	historyClearBtn.addEventListener('mousedown', handleHistoryClearMouseDown)
	historyClearBtn.addEventListener('click', handleHistoryClearClick)
	doc.addEventListener('mousedown', handleDocumentMouseDown)
	browser.storage.onChanged.addListener(handleStorageChanged)

	const ready = browser.storage.local.get(PANEL_FILTER_HISTORY_KEY).then(result => {
		if (!historyChangedDuringLoad) history = normalizeFilterHistory(result[PANEL_FILTER_HISTORY_KEY])
		if (doc.activeElement === input && !historyOpen) openHistory()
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
			container.removeEventListener('keydown', handleEscape)
			container.removeEventListener('focusout', handleFocusOut)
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
