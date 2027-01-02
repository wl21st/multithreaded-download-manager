import {
	DownloadState, TaskData, TaskProgress, MultithreadedTaskData, TaskCreationResult, TaskAdmissionOptions, TaskEditResult, DuplicateReason
} from "../common/task-data.js";
import { remoteProxy } from "../util/webext/remote.js";
import { resolveFilename, filenameRequirementsInitialized } from "./filename-template.js";
import { AssertionError } from "../util/error.js";
import { SimpleStorage } from "../util/storage.js";
import { Logger } from "./logger.js";
import { localSettings, S } from "./settings.js";
import { NETWORK_OPTIONS_KEYS } from "../common/settings.js";
import { isValidProtocolURL, formatTimeSpan, getURLMatchingKey, getTaskURLMatchingKeys } from "../common/common.js";
import { admissionOptionsFor, DuplicateUrlGuard } from "../common/url-admission.js";
import { formatDuplicateSkipMessage } from "../common/duplicate-report.js";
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
	private static readonly storage: SimpleStorage
	private static readonly urlAdmissionGuard = new DuplicateUrlGuard(
		{
			getTasks: () => Task.list.map(task => ({
				id: task.id,
				url: task.data.url,
				submittedUrl: task.data.submittedUrl,
				state: task.data.state,
				historyUnpersisted: task.data.historyId === undefined || task.historySyncFailed,
			})),
		},
		{
			findBlockingMatches: (urlKeys, options) => DownloadHistory.findBlockingHistoryMatches(
				urlKeys,
				{
					...(options?.excludeHistoryId !== undefined ? { excludeId: options.excludeHistoryId } : {}),
					...(options?.normalized !== undefined ? { normalized: options.normalized } : {}),
				},
			),
			findBlockingMatchesBatch: (urlKeyGroups, options) => DownloadHistory.findBlockingHistoryMatchesBatch(
				urlKeyGroups,
				{
					...(options?.excludeHistoryId !== undefined ? { excludeId: options.excludeHistoryId } : {}),
					...(options?.normalized !== undefined ? { normalized: options.normalized } : {}),
				},
			),
		},
		error => console.error('Failed to query download history; falling back to retained tasks:', error),
		{
			normalizeRepeatedQuery: () => S.normalizeRepeatedQueryUrls !== false,
		},
	)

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
				if (typeof value === 'string' && value !== '')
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

		const activeHistoryIds = new Set<number>()
		for (const task of Task.list) {
			if (task.data.historyId !== undefined && task.data.state !== 'failed') {
				activeHistoryIds.add(task.data.historyId)
			}
		}
		try {
			const reconciled = await DownloadHistory.reconcileOrphanedActiveEntries(activeHistoryIds)
			if (reconciled > 0) {
				console.warn(`Marked ${reconciled} orphaned active download history entries as failed`)
			}
		} catch (error) {
			console.error('Failed to reconcile orphaned download history entries:', error)
		}
	})()

	readonly id!: number
	readonly data!: Readonly<Data>
	readonly logger = new Logger()
	private historySyncPromise?: Promise<void>
	private historySyncFailed = false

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
		let historyRecordFailed = false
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
				historyRecordFailed = true
				console.error('Failed to record download history on task create:', error)
			}
		}

		const task = new constructor()
		Object.assign(task, { id, data })
		task.historySyncFailed = historyRecordFailed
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

	static async duplicateReasons(
		data: Readonly<Pick<TaskData, 'url' | 'submittedUrl'>>,
		options?: { excludeTaskId?: number; excludeHistoryId?: number },
	): Promise<DuplicateReason[]> {
		await this.initialization
		const decision = await this.urlAdmissionGuard.checkCandidate(data, options)
		return decision.allowed ? [] : decision.reasons
	}

	static async notifyDuplicates(entries: readonly (readonly DuplicateReason[])[]): Promise<void> {
		if (!entries.length) return
		try {
			await browser.notifications.create({
				type: 'basic',
				title: M.extensionName,
				message: formatDuplicateSkipMessage(entries),
			})
		} catch (error) {
			console.error('Failed to show duplicate URL notification:', error)
		}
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

		return this.urlAdmissionGuard.admitBatch(
			dataList,
			{
				create: async (data, decision) => {
					const task = await this.create(data)
					return decision.historyOverridden
						? { outcome: 'created', taskId: task.id, historyOverridden: true }
						: { outcome: 'created', taskId: task.id }
				},
				onDuplicate: (_data, decision) => ({ outcome: 'duplicate', reasons: decision.reasons }),
				onError: (_data, error) => taskCreationFailure(error),
			},
			admissionOptionsFor(options),
		)
	}

	static async createAdmittedBatch(
		dataList: readonly Readonly<TaskData>[],
		options?: TaskAdmissionOptions,
	): Promise<TaskCreationResult[]> {
		const results = await this.admitTasks(dataList, options)
		const duplicates = results.flatMap(result => result.outcome === 'duplicate' ? [result.reasons] : [])
		if (duplicates.length) {
			await this.notifyDuplicates(duplicates)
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
		if (this.historySyncPromise) {
			await this.historySyncPromise
		}
	}

	private scheduleHistorySync(snapshot: Readonly<TaskData>, patch: Partial<Data>) {
		const previous = this.historySyncPromise ?? Promise.resolve()
		const next = DownloadHistory.trackWrite(previous.then(async () => {
			if (this.data.historyId === undefined) {
				const historyId = await DownloadHistory.seedFromTask(snapshot)
				if (historyId !== undefined) {
					;(this.data as TaskData).historyId = historyId
					void Task.storage.set(this.id, this.data)
				}
				this.historySyncFailed = false
				return
			}
			const effectivePatch: Partial<TaskData> = this.historySyncFailed
				? { ...patch, state: snapshot.state }
				: patch
			const updated = await DownloadHistory.syncTaskUpdate(this.data.historyId, snapshot, effectivePatch)
			if (!updated && snapshot.state === 'completed') {
				const historyId = await DownloadHistory.seedFromTask(snapshot)
				if (historyId !== undefined) {
					;(this.data as TaskData).historyId = historyId
					void Task.storage.set(this.id, this.data)
				}
			}
			this.historySyncFailed = false
		}).catch(error => {
			this.historySyncFailed = true
			console.error('Failed to sync download history update:', error)
		}))
		this.historySyncPromise = next
	}

	private applyUpdate(data: Partial<Data>) {
		Object.assign(this.data, data)
		if (data.state !== undefined) Task.updateBadge(data.state)
		if (data.state === 'completed') Task.notifyCompleted()
		if (
			data.state !== undefined ||
			data.filename !== undefined ||
			data.totalSize !== undefined ||
			data.completedDate !== undefined ||
			data.submittedUrl !== undefined ||
			data.url !== undefined
		) {
			this.scheduleHistorySync({ ...this.data }, { ...data })
		}
		void taskSyncRemote.update(this.id, data)
	}

	editData(data: Partial<Data>, options?: { overrideDuplicates?: boolean }): boolean {
		return this.tryEditData(data, options).outcome === 'updated'
	}

	protected getEditRefusal(): Extract<TaskEditResult, { outcome: 'readonly' | 'failed' }> | undefined {
		if (!TaskData.isEditable(this.data)) return { outcome: 'readonly' }
		return undefined
	}

	private getEditedUrl(data: Partial<Data>, options?: { overrideDuplicates?: boolean }): string | undefined {
		if (this.data.finalizationReady || data.url === undefined || options?.overrideDuplicates) return undefined
		const keyOpts = { normalizeRepeatedQuery: S.normalizeRepeatedQueryUrls !== false }
		const nextKey = getURLMatchingKey(data.url, keyOpts)
		if (nextKey && !getTaskURLMatchingKeys(this.data, keyOpts).includes(nextKey)) return data.url
		return undefined
	}

	private tryEditData(data: Partial<Data>, options?: { overrideDuplicates?: boolean }): TaskEditResult {
		const refusal = this.getEditRefusal()
		if (refusal) return refusal
		const url = this.getEditedUrl(data, options)
		if (url !== undefined) {
			const reasons = Task.urlAdmissionGuard.getTransientReasons({ url }, { excludeTaskId: this.id })
			if (reasons.length) return { outcome: 'duplicate', reasons }
		}
		this.applyEdit(data)
		return { outcome: 'updated' }
	}

	protected applyEdit(data: Partial<Data>): void {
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

	async editDataAdmitted(data: Partial<Data>, options?: TaskAdmissionOptions): Promise<TaskEditResult> {
		const refusal = this.getEditRefusal()
		if (refusal) return refusal
		const url = this.getEditedUrl(data, options)
		if (url !== undefined) {
			const decision = await Task.urlAdmissionGuard.checkCandidate(
				{ url },
				{ ...options, excludeTaskId: this.id, excludeHistoryId: this.data.historyId },
			)
			if (Task.get(this.id) !== this) return { outcome: 'failed', error: M.e_unknownError }
			const currentRefusal = this.getEditRefusal()
			if (currentRefusal) return currentRefusal
			if (!decision.allowed) {
				await Task.notifyDuplicates([decision.reasons])
				return { outcome: 'duplicate', reasons: decision.reasons }
			}
		}
		const result = this.tryEditData(data, options)
		if (result.outcome === 'duplicate') await Task.notifyDuplicates([result.reasons])
		return result
	}

	protected syncProgress(value: TaskProgress) {
		void taskSyncRemote.progress(this.id, value)
	}

	remove() /* virtual */ {
		const removedState = this.data.state
		const previous = this.historySyncPromise ?? Promise.resolve()
		this.historySyncPromise = DownloadHistory.trackWrite(previous.then(async () => {
			if (this.data.historyId !== undefined) {
				await DownloadHistory.markIncompleteRemovedAsFailed(this.data.historyId, removedState)
			}
		}).catch(error => console.error('Failed to mark removed task history as failed:', error)))
		void taskSyncRemote.remove(this.id)
		void Task.storage.delete(this.id)
		const i = Task.list.indexOf(this)
		if (i !== -1) Task.list.splice(i, 1)
		Task.updateBadge()
	}

	static syncInit() {
		void taskSyncRemote.init(this.list.map(task => ({
			id: task.id, data: task.data, progress: task.getProgress()
		})))
	}

	static countProgressing() {
		return this.list.filter(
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
		const soundURLPromise = this.allCompletedSoundURL
		let soundURL: string
		try {
			soundURL = await soundURLPromise
		} catch {
			if (this.allCompletedSoundURL === soundURLPromise)
				this.allCompletedSoundURL = undefined
			return
		}
		new Audio(soundURL).play().catch(() => { })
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

		let list = this.list.filter(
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
