import {
	PANEL_FILTER_HISTORY_KEY,
	PanelFilterHistoryChange,
	normalizeFilterHistory,
	recordFilterHistory,
	removeFilterHistoryEntry,
} from '../panel/panel-filter.js'

let pendingChange = Promise.resolve()

export function changePanelFilterHistory(change: PanelFilterHistoryChange) {
	// All panel views share this queue so each edit sees the preceding write.
	const operation = pendingChange.then(async () => {
		const stored = await browser.storage.local.get(PANEL_FILTER_HISTORY_KEY)
		const history = normalizeFilterHistory(stored[PANEL_FILTER_HISTORY_KEY])
		const next = change.type === 'clear' ? [] :
			change.type === 'remove' ? removeFilterHistoryEntry(history, change.query) :
				recordFilterHistory(history, change.query)
		if (next.length !== history.length || next.some((entry, i) => entry !== history[i])) {
			await browser.storage.local.set({ [PANEL_FILTER_HISTORY_KEY]: next })
		}
	})
	pendingChange = operation.catch(() => {})
	return operation
}
