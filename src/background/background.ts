import './init.js'
import './multithreaded-task.js'
import './monitor.js'

import { isWebExtOOPDisabled } from './webext-oop.js';
import { registerRemoteHandler } from "../util/webext/remote.js";
import type { EditSuggestionInitData } from "../common/edit-context.js";
import { MultithreadedTaskData, TaskData, TaskCreationResult, TaskAdmissionOptions } from "../common/task-data.js";
import { DownloadHistoryQuery } from "../common/download-history.js";
import { DownloadHistory } from "./download-history.js";
import { changePanelFilterHistory } from './panel-filter-history.js';
import { PanelFilterHistoryChange } from '../panel/panel-filter.js';
import { removeBrowserDownload } from "../common/common.js";
import { admissionOptionsFor } from "../common/url-admission.js";
import { Task } from "./task.js";
import { openPopupWindow, openOptions } from "./open-window.js";
import { SimpleMutableFile } from "../util/storage.js";
import { MultithreadedTask } from './multithreaded-task.js';
import { getCustomCSS, setCustomCSS } from './custom-css.js';
import { localSettings, S } from './settings.js';
import { EDIT_DIALOG_SETTINGS_KEYS, EditDialogSettings } from '../common/settings.js';
import { filenameRequirementsInitialized, platformOS } from './filename-template.js';
import { filenameSearchMenuItems, searchFilename } from './filename-search.js';
import {
	DestinationConfig,
	pickExplicitFolder,
	resolveGlobalDestination,
	resolveSystemDownloadsPreview,
	validateDestinationConfig,
} from './destination.js';
import { isNativeHostError, nativeHostClient } from './native-host-client.js';

function serializeHostError(err: unknown) {
	if (isNativeHostError(err)) {
		return { ok: false as const, code: err.code, error: err.message }
	}
	return {
		ok: false as const,
		code: 'IO_ERROR' as const,
		error: err instanceof Error ? err.message : String(err),
	}
}

export interface EditDialogInitData extends EditSuggestionInitData {
	taskData?: TaskData
}

export class BackgroundRemote {
	isWebExtOOPDisabled() { return isWebExtOOPDisabled }

	async openPopupWindow(url: string) { return openPopupWindow(url) }
	async openOptions() { return openOptions() }

	requestTaskSyncInit() { Task.syncInit(); Task.updateBadge() }

	async createTask(data: MultithreadedTaskData, options?: TaskAdmissionOptions) {
		return (await this.createTasks([data], undefined, options))[0]
	}

	async createTasks(
		dataList: MultithreadedTaskData[],
		sourceDownloadIds?: (number | null)[],
		options?: TaskAdmissionOptions,
	): Promise<TaskCreationResult[]> {
		const admissionOptions = admissionOptionsFor(options)
		const results = await Task.createAdmittedBatch(dataList, admissionOptions)
		if (sourceDownloadIds) await Promise.all(results.map(async (result, index) => {
			const id = sourceDownloadIds[index]
			if (result.outcome === 'created' && typeof id === 'number')
				await removeBrowserDownload(id)
		}))
		return results
	}

	async changePanelFilterHistory(change: PanelFilterHistoryChange) {
		await changePanelFilterHistory(change)
	}

	async queryDownloadHistory(query?: DownloadHistoryQuery) {
		return DownloadHistory.query(query)
	}

	async getDownloadHistoryByIds(ids: number[]) {
		return DownloadHistory.getEntriesByIds(ids)
	}

	async deleteDownloadHistoryItems(ids: number[]) {
		return DownloadHistory.deleteItems(ids)
	}

	async clearDownloadHistory() {
		return DownloadHistory.clear()
	}

	async importDownloadHistoryCsv(csvText: string) {
		return DownloadHistory.importCsv(csvText)
	}

	callTaskMethod(id: number, method: 'start' | 'pause' | 'reset' | 'remove') {
		const task = Task.get(id)
		if (task) task[method]()
	}

	async isStorageAvailable() {
		try {
			await Task.initialization
			return true
		} catch { return false }
	}

	async isConnectionAPIAvailable() {
		return !!MultithreadedTask.getPreferredConnectionClass()
	}

	async getFallbackEncoding() { return document.characterSet }

	async getTaskLog(id: number, skip: number) {
		const task = Task.get(id)
		return task && task.logger.get(skip)
	}

	async getTaskData(id: number) {
		const task = Task.get(id)
		return task && task.data
	}

	async getEditDialogInitData(taskId?: number) {
		await Promise.all([
			localSettings.initialization,
			filenameRequirementsInitialized,
			...(taskId !== undefined ? [Task.initialization] : []),
		])
		const settings = {} as EditDialogSettings
		for (const key of EDIT_DIALOG_SETTINGS_KEYS) {
			;(settings as any)[key] = S[key]
		}
		return {
			taskData: taskId !== undefined ? Task.get(taskId)?.data : undefined,
			settings,
			os: platformOS,
			fallbackEncoding: document.characterSet || 'UTF-8',
		}
	}

	async editTaskData(id: number, data: Partial<TaskData>, options?: TaskAdmissionOptions) {
		const task = Task.get(id)
		if (!task) return undefined
		return task.editDataAdmitted(data, options)
	}

	playAllCompletedSound() { Task.playAllCompletedSound() }

	getCustomCSS() { return getCustomCSS() }

	setCustomCSS(css: string) { return setCustomCSS(css) }

	async filenameSearchMenuItems() { return filenameSearchMenuItems }

	searchFilename(taskIds: number[], url: string) {
		return searchFilename(taskIds, url)
	}

	async getHelperStatus() {
		try {
			const ping = await nativeHostClient.ping()
			return { available: true as const, ...ping }
		} catch (err) {
			const info = serializeHostError(err)
			return { available: false as const, code: info.code, error: info.error }
		}
	}

	async resolveDestinationPreview() {
		try {
			const res = await resolveSystemDownloadsPreview()
			return { ok: true as const, ...res }
		} catch (err) {
			return serializeHostError(err)
		}
	}

	async validateDestinationConfig(config: DestinationConfig) {
		try {
			const res = await validateDestinationConfig(config)
			return { ok: true as const, ...res }
		} catch (err) {
			return serializeHostError(err)
		}
	}

	async pickDestinationFolder(initialPath?: string) {
		try {
			const res = await pickExplicitFolder(initialPath)
			return { ok: true as const, ...res }
		} catch (err) {
			return serializeHostError(err)
		}
	}

	async openTaskFile(id: number) {
		const task = Task.get(id)
		if (!task || task.data.state !== 'completed') {
			return { ok: false as const, code: 'FILE_NOT_FOUND' as const, error: 'Task not completed' }
		}
		if (task.data.completedFilePath) {
			try {
				await nativeHostClient.openFile({
					filePath: task.data.completedFilePath,
					rootPath: task.data.destination?.realRoot || task.data.destination?.rootPath,
				})
				return { ok: true as const }
			} catch (err) {
				return serializeHostError(err)
			}
		}
		if (task.data.fileAccessId != undefined) {
			try {
				await browser.downloads.open(task.data.fileAccessId)
				return { ok: true as const }
			} catch {
				return { ok: false as const, code: 'FILE_NOT_FOUND' as const, error: 'File unavailable' }
			}
		}
		return { ok: false as const, code: 'FILE_NOT_FOUND' as const, error: 'File unavailable' }
	}

	async revealTaskFile(id: number) {
		const task = Task.get(id)
		if (task?.data.completedFilePath) {
			try {
				await nativeHostClient.revealFile({
					filePath: task.data.completedFilePath,
					rootPath: task.data.destination?.realRoot || task.data.destination?.rootPath,
				})
				return { ok: true as const }
			} catch (err) {
				return serializeHostError(err)
			}
		}
		if (task?.data.fileAccessId != undefined) {
			try {
				await browser.downloads.show(task.data.fileAccessId)
				return { ok: true as const }
			} catch {
				return { ok: false as const, code: 'FILE_NOT_FOUND' as const, error: 'File unavailable' }
			}
		}
		const rootPath = task?.data.destination?.realRoot || task?.data.destination?.rootPath
		if (rootPath) {
			try {
				await nativeHostClient.openFile({ filePath: rootPath })
				return { ok: true as const }
			} catch (err) {
				return serializeHostError(err)
			}
		}
		try {
			const resolved = await resolveGlobalDestination()
			await nativeHostClient.openFile({ filePath: resolved.realRoot })
			return { ok: true as const }
		} catch {
			try {
				await browser.downloads.showDefaultFolder()
				return { ok: true as const }
			} catch (err) {
				return serializeHostError(err)
			}
		}
	}

	async deleteTaskFile(id: number) {
		const task = Task.get(id)
		if (!task || task.data.state !== 'completed') {
			return { ok: false as const, code: 'FILE_NOT_FOUND' as const, error: 'Task not completed' }
		}
		if (task.data.completedFilePath) {
			const rootPath = task.data.destination?.realRoot || task.data.destination?.rootPath
			if (!rootPath) {
				return { ok: false as const, code: 'PATH_CONFINEMENT' as const, error: 'Missing destination root for file deletion' }
			}
			try {
				await nativeHostClient.deleteFile({
					filePath: task.data.completedFilePath,
					rootPath,
				})
				task.remove()
				return { ok: true as const }
			} catch (err) {
				return serializeHostError(err)
			}
		}
		if (task.data.fileAccessId != undefined) {
			try {
				await browser.downloads.removeFile(task.data.fileAccessId)
			} catch { }
		}
		task.remove()
		return { ok: true as const }
	}

	async migrateLegacyTask(id: number) {
		const task = Task.get(id)
		if (!(task instanceof MultithreadedTask)) {
			return { ok: false as const, error: 'Task not found' }
		}
		return await task.migrateToDirectStorage()
	}

	async restartLegacyTaskDirect(id: number) {
		const task = Task.get(id)
		if (!(task instanceof MultithreadedTask)) {
			return { ok: false as const, error: 'Task not found' }
		}
		return await task.restartOnDirectStorage()
	}

	async finishLegacyExport(id: number) {
		const task = Task.get(id)
		if (!(task instanceof MultithreadedTask)) {
			return { ok: false as const, error: 'Task not found' }
		}
		return await task.finishLegacyExport()
	}
}
registerRemoteHandler(new BackgroundRemote)
