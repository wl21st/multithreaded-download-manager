import {
	DownloadState, TaskData, TaskProgress, MultithreadedTaskData, TaskCreationResult, TaskAdmissionOptions
} from "../common/task-data.js";
import { remoteProxy } from "../util/webext/remote.js";
import { resolveFilename, filenameRequirementsInitialized } from "./filename-template.js";
import { AssertionError } from "../util/error.js";
import { SimpleStorage } from "../util/storage.js";
import { Logger } from "./logger.js";
import { localSettings, S } from "./settings.js";
import { NETWORK_OPTIONS_KEYS } from "../common/settings.js";
import { isValidProtocolURL, formatTimeSpan, getURLMatchingKey } from "../common/common.js";
import { M } from "../util/webext/i18n.js";
import { DownloadHistory } from "./download-history.js";

export const taskSyncRemote = remoteProxy<
	import('../panel/panel').TaskSyncRemote>('TaskSyncRemote')

interface TaskConstructor {
	new(): Task
	onTasksRestored?(): void
}

function taskCreationFailure(error: unknown): TaskCreationResult {
	return {
		outcome: 'failed',
		error: error instanceof Error ? error.message : String(error),
	}
}

export abstract class Task<Data extends TaskData = TaskData> {
	private static nextId = 1
	protected static readonly list: Task[] = []
	private static readonly typeMap = new Map<string, TaskConstructor>()
	private static readonly urlReservations = new Set<string>()
	private static readonly storage: SimpleStorage

	static readonly initialization = (async () => {
		await localSettings.initialization
		await filenameRequirementsInitialized

		Object.assign(Task, { storage: await SimpleStorage.create('tasks') })
		Task.storage.get('') // test if storage is accessible

		const taskIds = (await Task.storage.keys() as number[])
		// .sort((v0, v1) => S.taskOrder.indexOf(v0) - S.taskOrder.indexOf(v1))

		for (const id of taskIds) {
			const data = await Task.storage.get(id) as TaskData

			// fix network parameters with incorrect type in v1
			for (const key of NETWORK_OPTIONS_KEYS) {
				const value = (data as MultithreadedTaskData)[key]
				if (typeof data === 'string' && value !== '')
					(data as MultithreadedTaskData)[key] = Number(value)
			}
			// fileAccessId is invalid after browser restart; completedFilePath persists on disk.
			data.fileAccessId = undefined

			try {
				const task = await Task.create(data, id)
				if (data.state === 'completed' && S.removeCompletedTasksOnStart)
					task.remove()
				if (data.state === 'failed' && S.removeFailedTasksOnStart)
					task.remove()
			} catch (error) { console.error(error) }
		}

		for (const constructor of Task.typeMap.values()) {
			constructor.onTasksRestored?.()
		}
	})()

	readonly id!: number
	readonly data!: Readonly<Data>
	readonly logger = new Logger()

	static registerType(T: TaskConstructor) { this.typeMap.set(T.name, T) }

	static async create(data: Readonly<TaskData>, loadFromId?: number) {
		// create new task after all existing tasks are loaded
		if (loadFromId === undefined) await this.initialization

		const id = loadFromId !== undefined ? loadFromId : this.nextId++
		if (Task.nextId <= id) Task.nextId = id + 1

		const dataRW: TaskData = data
		if (!isValidProtocolURL(data.referrer)) dataRW.referrer = undefined
		if (dataRW.submittedUrl === undefined) dataRW.submittedUrl = dataRW.url
		if (!dataRW.filenameTemplate && dataRW.filename)  // loaded from v1
			dataRW.filenameTemplate = dataRW.filename
		Object.assign(dataRW, resolveFilename(data))

		if (!data.type) {  // loaded from v1
			dataRW.type = 'MultithreadedTask'
			if (data.totalSize) dataRW.canResume = true
		}

		if (data.type === 'MultithreadedTask') {
			const dataMTRW = data as MultithreadedTaskData
			if (loadFromId !== undefined && !dataMTRW.storageAPI) // loaded from v2
				dataMTRW.storageAPI = 'MutableFile'
		}

		const constructor = this.typeMap.get(data.type)
		if (!constructor) throw new AssertionError('invalid task type')

		let createdHistoryId: number | undefined
		if (dataRW.historyId === undefined) {
			try {
				const historyId = loadFromId === undefined
					? await DownloadHistory.recordTaskCreated(dataRW)
					: await DownloadHistory.seedFromTask(dataRW)
				if (historyId !== undefined) {
					dataRW.historyId = historyId
					if (loadFromId === undefined) createdHistoryId = historyId
				}
			} catch (error) {
				console.error('Failed to record download history on task create:', error)
			}
		}

		const task = new constructor()
		Object.assign(task, { id, data })
		try {
			await task.init(loadFromId !== undefined)
		} catch (error) {
			if (createdHistoryId !== undefined) {
				void DownloadHistory.deleteItems([createdHistoryId]).catch(() => { })
			}
			throw error
		}
		this.list[S.newTaskAtTop ? 'unshift' : 'push'](task)
		task.onAddedToList(loadFromId !== undefined)
		void taskSyncRemote.create(id, task.data, S.newTaskAtTop)
		void Task.storage.set(id, task.data)
		this.updateBadge()
		return task
	}

	static async createAdmitted(
		data: Readonly<TaskData>,
		options?: TaskAdmissionOptions,
	): Promise<TaskCreationResult> {
		const [result] = await this.admitTasks([data], options)
		return result
	}

	private static async admitTasks(
		dataList: readonly Readonly<TaskData>[],
		options?: TaskAdmissionOptions,
	): Promise<TaskCreationResult[]> {
		if (!dataList.length) return []
		try {
			await this.initialization
		} catch (error) {
			return dataList.map(() => taskCreationFailure(error))
		}

		const ignoreHistory = Boolean(options?.ignoreHistory)
		const activeKeys = new Set<string>()
		const completedFallbackKeys = new Set<string>()
		for (const { data } of this.list) {
			const key = getURLMatchingKey(data.submittedUrl ?? data.url)
			if (!key) continue
			if (
				data.state === 'downloading' ||
				data.state === 'saving' ||
				data.state === 'queued' ||
				data.state === 'paused'
			) {
				activeKeys.add(key)
			} else if (data.state === 'completed') {
				completedFallbackKeys.add(key)
			}
		}

		// Each item checks active tasks and reserves its URL synchronously before any await.
		return Promise.all(dataList.map(async (data): Promise<TaskCreationResult> => {
			const key = getURLMatchingKey(data.submittedUrl ?? data.url)
			if (key && (activeKeys.has(key) || this.urlReservations.has(key)))
				return { outcome: 'duplicate' }

			if (key) this.urlReservations.add(key)
			try {
				let alreadyDownloaded = false
				if (key) {
					try {
						alreadyDownloaded = await DownloadHistory.hasDownloaded(key)
					} catch (error) {
						console.error('Failed to query download history; falling back to retained tasks:', error)
						alreadyDownloaded = completedFallbackKeys.has(key)
					}
				}
				if (alreadyDownloaded && !ignoreHistory) {
					return { outcome: 'duplicate' }
				}
				const task = await this.create(data)
				return alreadyDownloaded && ignoreHistory
					? { outcome: 'created', taskId: task.id, historyOverridden: true }
					: { outcome: 'created', taskId: task.id }
			} catch (error) {
				return taskCreationFailure(error)
			} finally {
				if (key) this.urlReservations.delete(key)
			}
		}))
	}

	static async createAdmittedBatch(
		dataList: readonly Readonly<TaskData>[],
		options?: TaskAdmissionOptions,
	): Promise<TaskCreationResult[]> {
		const results = await this.admitTasks(dataList, options)
		const duplicateCount = results.filter(result => result.outcome === 'duplicate').length
		if (duplicateCount) {
			try {
				await browser.notifications.create({
					type: 'basic',
					title: M.extensionName,
					message: M('duplicateUrlsSkipped', duplicateCount),
				})
			} catch (error) {
				console.error('Failed to show duplicate URL notification:', error)
			}
		}
		const overriddenCount = results.filter(
			result => result.outcome === 'created' && result.historyOverridden,
		).length
		if (overriddenCount) {
			try {
				await browser.notifications.create({
					type: 'basic',
					title: M.extensionName,
					message: M('historyOverrideStarted', overriddenCount),
				})
			} catch (error) {
				console.error('Failed to show history override notification:', error)
			}
		}
		return results
	}

	static get(id: number) { return this.list.find(task => task.id === id) }

	abstract init(isLoaded: boolean): Promise<void>
	onAddedToList(_isLoaded: boolean): void { }
	abstract start(): void
	abstract pause(): void
	abstract reset(): void
	protected abstract getProgress(chunks?: [] /* no detail */): TaskProgress
	abstract getChecksum(length: number): Promise<string>

	protected update(data: Partial<Data>) {
		this.applyUpdate(data)
		void Task.storage.set(this.id, this.data)
	}

	protected async commitUpdate(data: Partial<Data>) {
		await Task.storage.setCommitted(this.id, { ...this.data, ...data })
		this.applyUpdate(data)
	}

	private applyUpdate(data: Partial<Data>) {
		Object.assign(this.data, data)
		if (data.state !== undefined) Task.updateBadge(data.state)
		if (data.state === 'completed') Task.notifyCompleted()
		if (this.data.historyId !== undefined && (
			data.state !== undefined ||
			data.filename !== undefined ||
			data.totalSize !== undefined ||
			data.completedDate !== undefined ||
			data.submittedUrl !== undefined ||
			data.url !== undefined
		)) {
			void DownloadHistory.syncTaskUpdate(this.data.historyId, this.data, data)
				.catch(error => console.error('Failed to sync download history update:', error))
		}
		void taskSyncRemote.update(this.id, data)
	}

	editData(data: Partial<Data>) {
		if (!TaskData.isEditable(this.data)) return
		if (data.url !== undefined && data.url !== this.data.url)
			data = { substituteFilename: undefined, filenameMetadata: undefined, ...data, submittedUrl: data.url }
		// Retained payload metadata is immutable until explicit Reset.
		if (this.data.finalizationReady)
			data = { filenameTemplate: data.filenameTemplate ?? this.data.filenameTemplate } as Partial<Data>
		const isDownloading = this.data.state === 'downloading'
		if (isDownloading) this.pause()
		Object.assign(data, resolveFilename({ ...this.data, ...data }))
		this.update(data)
		if (isDownloading) this.start()
	}

	protected syncProgress(value: TaskProgress) {
		void taskSyncRemote.progress(this.id, value)
	}

	remove() /* virtual */ {
		if (this.data.historyId !== undefined) {
			void DownloadHistory.markIncompleteRemovedAsFailed(this.data.historyId, this.data.state)
				.catch(error => console.error('Failed to mark removed task history as failed:', error))
		}
		void taskSyncRemote.remove(this.id)
		void Task.storage.delete(this.id)
		const i = Task.list.indexOf(this)
		if (i !== -1) Task.list.splice(i, 1)
		Task.updateBadge()
	}

	static async syncInit() {
		void taskSyncRemote.init(this.list.map(task => ({
			id: task.id, data: task.data, progress: task.getProgress()
		})))
	}

	static countProgressing() {
		return [...this.list].filter(
			v => DownloadState.isProgressing(v.data.state)).length
	}

	// function defined in init.ts
	static updateBadge = (_suggestedState?: DownloadState) => { }

	private static allCompletedSoundURL?: Promise<string>

	static async playAllCompletedSound() {
		// moz-extension URL will cause intermittent NS_ERROR_DOM_MEDIA_METADATA_ERR
		if (!this.allCompletedSoundURL)
			this.allCompletedSoundURL = fetch('/sounds/completed.ogg')
				.then(r => r.blob()).then(b => URL.createObjectURL(b))
		new Audio(await this.allCompletedSoundURL).play()
	}

	private static notifyCompleted() {
		if (this.countProgressing()) return
		if (S.playSoundOnAllCompleted) this.playAllCompletedSound()
		if (S.showNotificationOnAllCompleted) {
			browser.notifications.create({
				type: 'basic',
				title: M.extensionName,
				message: M.allDownloadsCompleted,
			})
		}
	}

	static getTooltip() {
		const MAX_ITEMS = 5

		let list = [...this.list].filter(
			v => DownloadState.isProgressing(v.data.state))
		if (!list.length) return null
		if (!S.newTaskAtTop) list = list.reverse()
		let result = list.slice(0, MAX_ITEMS).map(t => {
			const { currentSize, averageSpeed } = t.getProgress([])
			let percentageText = '--%'
			let estimatedTime = '--:--'
			if (t.data.totalSize) {
				const percentage = currentSize / t.data.totalSize * 100
				percentageText = percentage.toFixed(percentage === 100 ? 0 : 1) + '%'
				if (averageSpeed)
					estimatedTime = formatTimeSpan((t.data.totalSize - currentSize)
						/ averageSpeed)
			}
			return `${percentageText} | ${estimatedTime} | ${t.data.filename ||
				t.data.filenameTemplate}  `
		})
		if (!S.newTaskAtTop) result = result.reverse()
		if (list.length > MAX_ITEMS)
			result.push(M('andAnotherNTasks', list.length - MAX_ITEMS))
		return result.join('\n')
	}
}