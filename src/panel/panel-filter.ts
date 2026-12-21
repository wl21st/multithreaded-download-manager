import { DownloadState } from '../common/task-data.js'

export const PANEL_FILTER_HISTORY_KEY = 'panelFilterHistory'
export const PANEL_FILTER_HISTORY_MAX = 20

export type TaskStateFilter = 'all' | 'active' | 'paused' | 'completed' | 'failed'

export type PanelFilterHistoryChange =
	| { type: 'record' | 'remove'; query: string }
	| { type: 'clear' }

export interface FilterableTask {
	filename?: string
	url?: string
	state?: DownloadState
}

export function matchesTaskState(
	state: DownloadState | undefined,
	filter: TaskStateFilter
): boolean {
	if (filter === 'all') return true
	if (!state) return false
	if (filter === 'active') return DownloadState.isProgressing(state)
	return state === filter
}

export function matchesTaskFilter(
	task: FilterableTask,
	keywords: readonly string[],
	stateFilter: TaskStateFilter = 'all'
): boolean {
	return matchesTaskState(task.state, stateFilter) && matchesTaskKeywords(task, keywords)
}

export function parseFilterKeywords(query: string): string[] {
	const trimmed = query.trim().toLowerCase()
	if (!trimmed) return []
	return trimmed.split(/\s+/)
}

export function matchesTaskKeywords(
	task: FilterableTask,
	keywords: readonly string[]
): boolean {
	if (!keywords.length) return true
	const filename = (task.filename || '').toLowerCase()
	const url = (task.url || '').toLowerCase()
	return keywords.every(keyword => filename.includes(keyword) || url.includes(keyword))
}

export function normalizeFilterHistory(
	raw: unknown,
	maxItems = PANEL_FILTER_HISTORY_MAX
): string[] {
	if (!Array.isArray(raw) || maxItems <= 0) return []
	const seen = new Set<string>()
	const result: string[] = []
	for (const item of raw) {
		if (typeof item !== 'string') continue
		const trimmed = item.trim()
		if (!trimmed) continue
		const key = trimmed.toLowerCase()
		if (seen.has(key)) continue
		seen.add(key)
		result.push(trimmed)
		if (result.length >= maxItems) break
	}
	return result
}

export function recordFilterHistory(
	history: readonly string[],
	query: string,
	maxItems = PANEL_FILTER_HISTORY_MAX
): string[] {
	const trimmed = query.trim()
	if (!trimmed || maxItems <= 0) return normalizeFilterHistory(history, maxItems)
	const key = trimmed.toLowerCase()
	const next = [trimmed, ...history.filter(entry => entry.trim().toLowerCase() !== key)]
	return normalizeFilterHistory(next, maxItems)
}

export function removeFilterHistoryEntry(
	history: readonly string[],
	query: string
): string[] {
	const key = query.trim().toLowerCase()
	if (!key) return [...history]
	return history.filter(entry => entry.trim().toLowerCase() !== key)
}

export function filterHistorySuggestions(
	history: readonly string[],
	input: string
): string[] {
	const keywords = parseFilterKeywords(input)
	if (!keywords.length) return [...history]
	return history.filter(entry => {
		const lower = entry.toLowerCase()
		return keywords.every(keyword => lower.includes(keyword))
	})
}
