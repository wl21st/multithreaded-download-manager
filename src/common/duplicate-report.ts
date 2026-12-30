import { M } from '../util/webext/i18n.js'
import type { DuplicateReason } from './task-data.js'

const TASK_STATE_MESSAGE = {
	queued: 'duplicateReasonTaskQueued',
	downloading: 'duplicateReasonTaskDownloading',
	saving: 'duplicateReasonTaskSaving',
	paused: 'duplicateReasonTaskPaused',
} as const

const HISTORY_STATUS_MESSAGE = {
	downloaded: 'historyStatusDownloaded',
	queued: 'historyStatusQueued',
	downloading: 'historyStatusDownloading',
	paused: 'historyStatusPaused',
} as const

export function describeDuplicateReason(reason: DuplicateReason): string {
	switch (reason.kind) {
		case 'task':
			return M(TASK_STATE_MESSAGE[reason.state])
		case 'in-flight':
			return M('duplicateReasonInFlight')
		case 'history':
			return M('duplicateReasonHistory', M(HISTORY_STATUS_MESSAGE[reason.status]))
		case 'retained-completion':
			return M('duplicateReasonRetainedCompletion')
	}
}

/** Localized, de-duplicated labels for one entry's reasons (for on-page feedback). */
export function describeDuplicateReasons(reasons: readonly DuplicateReason[]): string[] {
	return [...new Set(reasons.map(describeDuplicateReason))]
}

function duplicateReasonGroupKey(reason: DuplicateReason): string {
	switch (reason.kind) {
		case 'task':
			return `task:${reason.state}`
		case 'history':
			return `history:${reason.status}`
		case 'in-flight':
		case 'retained-completion':
			return reason.kind
	}
}

/** One dialog line for a submitted URL and its outcome detail (reasons or an error). */
export function formatEntryLabel(url: string | undefined, detail: string): string {
	return `${url} — ${detail}`
}

/**
 * Groups skipped entries by reason. An entry counts once under each of its
 * distinct reasons, so group counts may overlap; the total stays per entry.
 */
export function summarizeDuplicateSkips(entries: readonly (readonly DuplicateReason[])[]): string[] {
	const groups = new Map<string, { reason: DuplicateReason; count: number }>()
	for (const reasons of entries) {
		const seen = new Set<string>()
		for (const reason of reasons) {
			const key = duplicateReasonGroupKey(reason)
			if (seen.has(key)) continue
			seen.add(key)
			const group = groups.get(key)
			if (group) group.count++
			else groups.set(key, { reason, count: 1 })
		}
	}
	return [...groups.values()].map(({ reason, count }) =>
		M('duplicateSkipGroupLine', describeDuplicateReason(reason), count),
	)
}

/** Notification body for one submission. It never contains URL text. */
export function formatDuplicateSkipMessage(entries: readonly (readonly DuplicateReason[])[]): string {
	return [
		M('duplicateUrlsSkipped', entries.length),
		...summarizeDuplicateSkips(entries),
		M('duplicateSkipReview'),
	].join('\n')
}
