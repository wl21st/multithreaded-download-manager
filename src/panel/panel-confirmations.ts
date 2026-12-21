import { DownloadState } from "../common/task-data.js"
import { remoteSettings } from "../common/settings.js"

export interface PanelConfirmationFlags {
	skipConfirmDeleteFile: boolean
	skipConfirmRemoveTask: boolean
}

export function createPanelConfirmationFlags(
	initial: Partial<PanelConfirmationFlags> = {}
): PanelConfirmationFlags {
	return {
		skipConfirmDeleteFile: Boolean(initial.skipConfirmDeleteFile),
		skipConfirmRemoveTask: Boolean(initial.skipConfirmRemoveTask),
	}
}

export function applyConfirmationStorageChanges(
	flags: PanelConfirmationFlags,
	changes: Record<string, browser.storage.StorageChange>,
	areaName: string
): boolean {
	if (areaName !== 'local') return false
	let updated = false
	if ('skipConfirmDeleteFile' in changes) {
		flags.skipConfirmDeleteFile = Boolean(changes.skipConfirmDeleteFile.newValue)
		updated = true
	}
	if ('skipConfirmRemoveTask' in changes) {
		flags.skipConfirmRemoveTask = Boolean(changes.skipConfirmRemoveTask.newValue)
		updated = true
	}
	return updated
}

export function shouldConfirmDeleteFile(
	state: DownloadState,
	flags: PanelConfirmationFlags
): boolean {
	return state === 'completed' && !flags.skipConfirmDeleteFile
}

export function shouldConfirmRemoveTask(
	state: DownloadState,
	flags: PanelConfirmationFlags
): boolean {
	return state !== 'completed' && !flags.skipConfirmRemoveTask
}

export function shouldConfirmRemoveTasks(
	states: readonly DownloadState[],
	flags: PanelConfirmationFlags
): boolean {
	return !flags.skipConfirmRemoveTask && states.some(state => state !== 'completed')
}

export function initPanelConfirmationFlags(
	flags: PanelConfirmationFlags = createPanelConfirmationFlags()
): { flags: PanelConfirmationFlags; ready: Promise<PanelConfirmationFlags> } {
	const ready = remoteSettings
		.load(['skipConfirmDeleteFile', 'skipConfirmRemoveTask'])
		.then(loaded => {
			flags.skipConfirmDeleteFile = Boolean(loaded.skipConfirmDeleteFile)
			flags.skipConfirmRemoveTask = Boolean(loaded.skipConfirmRemoveTask)
			return flags
		})
	browser.storage.onChanged.addListener((changes, areaName) => {
		applyConfirmationStorageChanges(flags, changes, areaName)
	})
	return { flags, ready }
}
