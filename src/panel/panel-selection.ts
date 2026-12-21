import { DownloadState } from '../common/task-data.js'

export interface SelectableTaskState {
	state: DownloadState
	canResume?: boolean
}

export interface SelectionActionEligibility {
	canStart: boolean
	canPause: boolean
	canRemove: boolean
}

export function getSelectionActionEligibility(
	tasks: readonly SelectableTaskState[]
): SelectionActionEligibility {
	if (!tasks.length) {
		return { canStart: false, canPause: false, canRemove: false }
	}
	return {
		canStart: tasks.some(task => task.state === 'paused' || task.state === 'failed'),
		canPause: tasks.some(task => DownloadState.canPause(task.state)),
		canRemove: true,
	}
}

export function resolveContextMenuTargets<T>(
	contextMenuTask: T | null,
	selectedTasks: readonly T[]
): T[] {
	if (!contextMenuTask) return []
	if (selectedTasks.length > 1 && selectedTasks.includes(contextMenuTask)) {
		return [...selectedTasks]
	}
	return [contextMenuTask]
}

export type SelectionShortcutAction = 'select-all' | 'clear-selection' | null

export interface SelectionShortcutContext {
	key: string
	ctrlKey: boolean
	metaKey: boolean
	altKey: boolean
	shiftKey: boolean
	enableTaskSelection: boolean
	hasSelection: boolean
	isEditModalOpen: boolean
	isEditableTarget: boolean
	isFilterInputFocused: boolean
	isFilterHistoryOpen: boolean
}

export function getSelectionShortcutAction(
	ctx: SelectionShortcutContext
): SelectionShortcutAction {
	if (ctx.isEditModalOpen || ctx.isEditableTarget) return null
	if ((ctx.ctrlKey || ctx.metaKey) && !ctx.altKey && !ctx.shiftKey && ctx.key.toLowerCase() === 'a') {
		return ctx.enableTaskSelection ? 'select-all' : null
	}
	if (ctx.key === 'Escape' && !ctx.ctrlKey && !ctx.metaKey && !ctx.altKey && !ctx.shiftKey) {
		if (ctx.isFilterInputFocused || ctx.isFilterHistoryOpen || !ctx.hasSelection) return null
		return 'clear-selection'
	}
	return null
}
