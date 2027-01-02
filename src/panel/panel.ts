import { registerRemoteHandler } from "../util/webext/remote.js";
import { applyI18n, applyI18nAttr, M } from "../util/webext/i18n.js";
import {
	DownloadState, TaskData, TaskProgress, TaskProgressItems, TaskSyncBootstrapItem,
	taskActions, TaskActionDetail, taskActionPrefix, MultithreadedTaskData, filenameSearchPrefix
} from "../common/task-data.js"
import { importTemplate } from "../util/dom.js";
import { formatSize, backgroundRemote, formatTimeSpan } from "../common/common.js";
import { remoteSettings } from "../common/settings.js";
import { createPanelEditModal } from "./edit-modal.js";
import {
	initPanelConfirmationFlags,
	shouldConfirmDeleteFile,
	shouldConfirmRemoveTask,
	shouldConfirmRemoveTasks,
} from "./panel-confirmations.js";
import { matchesTaskFilter, TaskStateFilter } from "./panel-filter.js";
import { createPanelFilterController, getPanelFilterElements } from "./panel-filter-ui.js";
import {
	getSelectionActionEligibility,
	getSelectionShortcutAction,
	resolveContextMenuTargets,
} from "./panel-selection.js";
import { buildActivateWindowUpdate, detectPanelMode } from "./panel-window.js";

const { flags: confirmationFlags } = initPanelConfirmationFlags()
const emptyFilteredTasksEl = document.getElementById('empty-filtered-tasks')
const selectionBarEl = document.getElementById('selection-bar')
const selectionCountEl = document.getElementById('selection-count')
const startSelectedBtn = document.getElementById('start-selected') as HTMLButtonElement | null
const pauseSelectedBtn = document.getElementById('pause-selected') as HTMLButtonElement | null
const removeSelectedBtn = document.getElementById('remove-selected') as HTMLButtonElement | null
const searchFilenameButton = document.getElementById('search-filename') as HTMLButtonElement
const clearSelectionBtn = document.getElementById('clear-selection') as HTMLButtonElement | null
const stateFilterBarEl = document.getElementById('task-state-filter')
const stateFilterChips = stateFilterBarEl
	? [...stateFilterBarEl.querySelectorAll<HTMLButtonElement>('.state-filter-chip')]
	: []
let activeFilterKeywords: string[] = []
let activeFilterState: TaskStateFilter = 'all'

applyI18n()
applyI18nAttr('title')
applyI18nAttr('placeholder')
applyI18nAttr('aria-label')

const editModalEl = document.getElementById('edit-task-modal')
const panelEditModal = editModalEl ? createPanelEditModal(editModalEl) : undefined

let todayFormat: Intl.DateTimeFormat | undefined
let thisYearFormat: Intl.DateTimeFormat | undefined
let olderDateFormat: Intl.DateTimeFormat | undefined

function formatCompletedDate(date: Date) {
	if (Number.isNaN(date.getTime())) return date.toLocaleString()
	const now = new Date()
	if (date.getFullYear() !== now.getFullYear()) {
		olderDateFormat ??= new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
		return olderDateFormat.format(date)
	}
	if (date.getMonth() === now.getMonth() && date.getDate() === now.getDate()) {
		todayFormat ??= new Intl.DateTimeFormat(undefined, { hour12: false, hour: '2-digit', minute: '2-digit' })
		return todayFormat.format(date)
	}
	thisYearFormat ??= new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
	return thisYearFormat.format(date)
}

const pendingWriteMaskColor = 'rgba(255, 255, 255, 0.4)'
const progressRenderIntervalMs = 1000

const stateIcons = {
	downloading: '../icons/extra-icons.svg#play',
	saving: '../icons/photon-icons.svg#save',
	failed: '../icons/photon-icons.svg#stop',
	paused: '../icons/extra-icons.svg#pause',
	completed: '../icons/photon-icons.svg#check',
	queued: '../icons/photon-icons.svg#history',
}

const taskActionsObject = Object.fromEntries(taskActions.filter(
	([key]) => typeof key === 'string') as [string, TaskActionDetail][])

let taskTemplate: HTMLTemplateElement | undefined

function getTaskTemplate() {
	if (taskTemplate) return taskTemplate
	taskTemplate = document.getElementById('x-task-template') as HTMLTemplateElement
	for (const button of taskTemplate.content.querySelectorAll<HTMLButtonElement>('.task-action')) {
		const action = button.dataset.action as keyof I18nMessages
		const shiftAction = taskActionsObject[action].shift
		button.title = shiftAction ?
			M('actionTitleWithShift', M[action], M[shiftAction]) : M[action]
	}
	return taskTemplate
}

const byteSymbol = M.byteSymbol

class XTaskElement extends HTMLElement {
	static readonly parent = document.getElementById('tasks')! as HTMLElement
	private static enableTaskSelection = false
	private static selectionStart: XTaskElement | undefined
	private static visibleTaskCount = 0
	static isSelectionEnabled() {
		return this.enableTaskSelection
	}
	static get(taskId: number) {
		return document.getElementById('x-task-' + taskId) as XTaskElement | null
	}

	static getAll() {
		return [...this.parent.querySelectorAll('.task') as NodeListOf<XTaskElement>]
	}
	static getVisible() {
		return [...this.parent.querySelectorAll('.task:not([hidden])') as NodeListOf<XTaskElement>]
	}
	static getSelected() {
		return [...this.parent.querySelectorAll(
			'.task.selected') as NodeListOf<XTaskElement>]
	}

	static updateEmptyFilteredState() {
		if (!emptyFilteredTasksEl) return
		const hidden = this.visibleTaskCount > 0 || !this.parent.firstElementChild
		if (emptyFilteredTasksEl.hidden !== hidden) emptyFilteredTasksEl.hidden = hidden
	}

	static appendTask(task: XTaskElement, atTop: boolean) {
		task.hidden = !matchesTaskFilter(task.data, activeFilterKeywords, activeFilterState)
		this.parent[atTop ? 'prepend' : 'append'](task)
		if (!task.hidden) this.visibleTaskCount++
	}

	static applyFilter(keywords?: readonly string[], stateFilter?: TaskStateFilter) {
		if (keywords !== undefined) activeFilterKeywords = [...keywords]
		if (stateFilter !== undefined) activeFilterState = stateFilter
		let selectionChanged = false
		this.visibleTaskCount = 0
		for (const task of this.getAll()) {
			task.hidden = !matchesTaskFilter(task.data, activeFilterKeywords, activeFilterState)
			if (task.hidden) {
				if (this.deselectHiddenTask(task)) selectionChanged = true
			} else {
				this.visibleTaskCount++
			}
		}
		if (selectionChanged) this.updateSelectionToolButtons()
		this.updateEmptyFilteredState()
	}

	private static deselectHiddenTask(task: XTaskElement) {
		if (this.selectionStart === task) this.selectionStart = undefined
		if (!task.classList.contains('selected')) return false
		task.classList.remove('selected')
		return true
	}

	private static applyFilterToTask(task: XTaskElement) {
		const hidden = !matchesTaskFilter(task.data, activeFilterKeywords, activeFilterState)
		if (task.hidden === hidden) return false
		task.hidden = hidden
		this.visibleTaskCount += hidden ? -1 : 1
		if (hidden && this.deselectHiddenTask(task)) this.updateSelectionToolButtons()
		this.updateEmptyFilteredState()
		return true
	}

	private static updateSelectionToolButtons() {
		const selected = this.getSelected()
		const hasSelected = selected.length > 0
		if (selectionBarEl) {
			selectionBarEl.hidden = !this.enableTaskSelection || !hasSelected
		}
		if (selectionCountEl) {
			selectionCountEl.textContent = hasSelected ? M('selectionCount', String(selected.length)) : ''
		}
		const eligibility = getSelectionActionEligibility(selected.map(t => t.data))
		if (startSelectedBtn) startSelectedBtn.disabled = !eligibility.canStart
		if (pauseSelectedBtn) pauseSelectedBtn.disabled = !eligibility.canPause
		if (removeSelectedBtn) removeSelectedBtn.disabled = !eligibility.canRemove
		searchFilenameButton.disabled = !hasSelected
	}

	static selectAllVisible() {
		for (const t of this.getVisible()) t.classList.add('selected')
		this.updateSelectionToolButtons()
	}

	static clearSelection() {
		for (const t of this.getSelected()) t.classList.remove('selected')
		this.selectionStart = undefined
		this.updateSelectionToolButtons()
	}

	static toggleSelectAll() {
		const visible = this.getVisible()
		const willSelect = visible.some(t => !t.classList.contains('selected'))
		for (const t of visible) t.classList.toggle('selected', willSelect)
		this.updateSelectionToolButtons()
	}

	protected static initialization = (async () => {
		XTaskElement.enableTaskSelection = await remoteSettings.get("enableTaskSelection")
		document.documentElement.classList.toggle(
			'enable-selection', XTaskElement.enableTaskSelection)
		XTaskElement.updateSelectionToolButtons()
	})()

	readonly taskId!: number

	init(taskId: number, data: TaskData, progress?: TaskProgress) {
		void ((this.taskId as number) = taskId)
		this.classList.add('task')
		this.appendChild(importTemplate(getTaskTemplate()))
		this.id = 'x-task-' + this.taskId
		this.update(data, progress)

		this.addEventListener('dblclick', ({ target, shiftKey }) => {
			if (this.contains((target as Element).closest('button'))) return
			for (const [key, detail] of taskActions) {
				if (typeof key === 'string' &&
					detail.primary && this.isActionShown(detail)) {
					this.callAction(key, shiftKey)
					return
				}
			}
		})

		this.querySelector('.legacy-action-migrate')!.addEventListener('click', async () => {
			const res = await backgroundRemote.migrateLegacyTask(this.taskId)
			if (!res || !res.ok) this.showError((res && res.error) || M.e_unknownError)
		})
		this.querySelector('.legacy-action-restart')!.addEventListener('click', async () => {
			if (!confirm(M.confirmRestartLegacyDirect)) return
			const res = await backgroundRemote.restartLegacyTaskDirect(this.taskId)
			if (!res || !res.ok) this.showError((res && res.error) || M.e_unknownError)
		})
		this.querySelector('.legacy-action-finish')!.addEventListener('click', async () => {
			const res = await backgroundRemote.finishLegacyExport(this.taskId)
			if (!res || !res.ok) this.showError((res && res.error) || M.e_unknownError)
		})

		this.addEventListener('click', ({ target, shiftKey, ctrlKey }) => {
			if (taskFilter?.getQuery().trim()) void taskFilter.commitCurrentQuery()
			const actionButton = (target as HTMLElement).closest(
				'.task-action') as HTMLButtonElement | null
			if (actionButton) {
				const action = actionButton.dataset.action
				if (action) this.callAction(action, shiftKey)
			} else if (XTaskElement.enableTaskSelection) {
				// make sure selectionStart is valid (should not run)
				if (XTaskElement.selectionStart &&
					(XTaskElement.selectionStart.parentNode !== XTaskElement.parent ||
						XTaskElement.selectionStart.hidden))
					XTaskElement.selectionStart = undefined
				if (shiftKey && XTaskElement.selectionStart) {
					if (!ctrlKey) for (const v of XTaskElement.getSelected())
						v.classList.remove('selected')
					const visibleTasks = XTaskElement.getVisible()
					const start = visibleTasks.indexOf(XTaskElement.selectionStart)
					const end = visibleTasks.indexOf(this)
					for (let i = Math.max(Math.min(start, end), 0);
						i <= Math.max(start, end); ++i)
						visibleTasks[i].classList.add('selected')
				} else {
					if (ctrlKey) {
						this.classList.toggle('selected')
					} else {
						const selected = XTaskElement.getSelected()
						for (const v of selected) v.classList.remove('selected')
						if (!(selected.length === 1 && selected[0] === this))
							this.classList.add('selected')
					}
					XTaskElement.selectionStart = this
				}
				XTaskElement.updateSelectionToolButtons()
			}
		})

		return this
	}

	remove() { // specifically called in TaskSyncRemote.remove
		if (this.parentNode === XTaskElement.parent && !this.hidden) XTaskElement.visibleTaskCount--
		super.remove()
		if (XTaskElement.selectionStart === this)
			XTaskElement.selectionStart = undefined
		if (this.classList.contains('selected'))
			XTaskElement.updateSelectionToolButtons()
		XTaskElement.updateEmptyFilteredState()
	}

	readonly data: Readonly<TaskData> = {} as TaskData
	readonly progress: TaskProgress = {
		items: {}, currentSize: 0, currentThreads: 0, currentWarnings: 0
	}

	update(data: Partial<TaskData>, initialProgress?: TaskProgress) {
		Object.assign(this.data, data)

		if (data.filename !== undefined ||
			data.completedFilePath !== undefined ||
			data.destination !== undefined ||
			(this.data.filename === undefined && data.url !== undefined)) {
			const span = this.querySelector('.filename') as HTMLElement
			const displayName = this.data.filename || 'download'
			const pathHint = this.data.completedFilePath || this.data.destination?.realRoot || this.data.destination?.rootPath
			span.textContent = displayName
			span.title = pathHint ? `${displayName}\n${pathHint}` : displayName
		}

		if (data.legacyTransitionState !== undefined ||
			data.legacyStagedBytes !== undefined ||
			data.finalizationReady !== undefined) {
			const legacyRow = this.querySelector('.legacy-transition-row') as HTMLElement
			const isLegacyPending = this.data.legacyTransitionState === 'pending'
			legacyRow.hidden = !isLegacyPending
			if (isLegacyPending) {
				const notice = legacyRow.querySelector('.legacy-notice') as HTMLElement
				const stagedBytes = this.data.legacyStagedBytes || 0
				const requiredBytes = Math.max(stagedBytes, this.data.totalSize || 0)
				const stagedText = formatSize(stagedBytes) + byteSymbol
				const requiredText = formatSize(requiredBytes) + byteSymbol
				notice.textContent = M('legacyStorageNotice', this.data.legacyStorageAPI || 'IndexedDB', stagedText, requiredText)
				const finishBtn = legacyRow.querySelector('.legacy-action-finish') as HTMLButtonElement
				finishBtn.hidden = !this.data.finalizationReady
			}
		}

		if (data.totalSize !== undefined) {
			this.querySelector('.total-size')!.textContent =
				formatSize(data.totalSize) + byteSymbol
			if (!initialProgress) this.updateProgressTexts()
		}

		if (data.state !== undefined) {
			this.dataset.state = data.state
			const iconUse = this.querySelector('.state-icon use') as SVGUseElement
			iconUse.setAttribute('href', stateIcons[data.state])
			iconUse.style.color = DownloadState.colors[data.state]
			if (!initialProgress) this.drawProgress(this.progress.items, true)
		}
		if (initialProgress) this.updateProgress(initialProgress)

		if (data.state !== undefined || data.canResume !== undefined) {
			for (const button of this.querySelectorAll(
				'.task-action') as NodeListOf<HTMLElement>) {
				const shown = this.isActionShown(
					taskActionsObject[button.dataset.action!])
				if (shown !== undefined) button.hidden = !shown
			}
		}

		if (data.error !== undefined /* string | null */)
			this.showError(data.error)

		if (data.state === 'completed' || data.completedDate !== undefined)
			if (this.data.state === 'completed' && this.data.completedDate)
				this.showError(formatCompletedDate(this.data.completedDate))

		if ((data as Partial<MultithreadedTaskData>).maxThreads !== undefined ||
			data.canResume !== undefined) {
			this.querySelector('.max-threads')!.textContent = this.data.canResume ?
				(this.data as MultithreadedTaskData).maxThreads + '' : '-'
		}

		if (this.parentNode === XTaskElement.parent && ('filename' in data || 'url' in data || 'state' in data)) {
			const visibilityChanged = XTaskElement.applyFilterToTask(this)
			if (!visibilityChanged && 'state' in data && this.classList.contains('selected')) {
				XTaskElement.updateSelectionToolButtons()
			}
		}
	}

	private updateProgressTexts() {
		const { currentSize, averageSpeed, currentThreads } = this.progress
		this.querySelector('.average-speed')!.textContent =
			(averageSpeed ? formatSize(averageSpeed) : '-- ')
			+ byteSymbol + '/s'
		this.querySelector('.current-size')!.textContent =
			formatSize(currentSize) + byteSymbol
		this.querySelector('.current-threads')!.textContent = currentThreads + ''

		if (this.data.totalSize) {
			const percentage = Math.floor(
				currentSize / this.data.totalSize * 1000) / 10
			this.querySelector('.percentage')!.textContent =
				percentage.toFixed(percentage === 100 ? 0 : 1) + '%'

			this.querySelector('.estimated-time')!.textContent = averageSpeed
				? formatTimeSpan((this.data.totalSize - currentSize) / averageSpeed)
				: '--:--'
		}
	}

	updateProgress(value: TaskProgress) {
		if (value.reset)
			for (const key of Object.keys(this.progress.items))
				delete this.progress.items[Number(key)]
		Object.assign(this.progress.items, value.items)
		this.drawProgress(value.items, !!value.reset)
		this.progress.currentSize = value.currentSize
		this.progress.averageSpeed = value.averageSpeed
		this.progress.currentThreads = value.currentThreads
		this.progress.currentWarnings = value.currentWarnings
		this.updateProgressTexts()
	}

	private progressContext?: CanvasRenderingContext2D

	private drawProgress(items: TaskProgressItems, clear: boolean) {
		const { totalSize } = this.data
		const ranges = totalSize ? Object.entries(items) : []
		if (!ranges.length && !(clear && this.progressContext)) return

		const context = this.progressContext ??=
			this.querySelector<HTMLCanvasElement>('.progress-canvas')!.getContext('2d')!
		const { width, height } = context.canvas
		if (clear) context.clearRect(0, 0, width, height)
		if (!totalSize) return

		for (const [key, { currentSize, writtenSize }] of ranges) {
			const position = Number(key)
			context.fillStyle = DownloadState.colors[this.data.state]

			const x0 = Math.round(position / totalSize * width)
			const xc = Math.round((position + currentSize) / totalSize * width)
			let currentWidth = xc - x0
			if (currentSize && currentWidth < 1) currentWidth = 1
			context.fillRect(x0, 0, currentWidth, height)
			if (writtenSize < currentSize) {
				const xw = Math.round((position + writtenSize) / totalSize * width)
				context.fillStyle = pendingWriteMaskColor
				context.fillRect(xw, 0, xc - xw, height)
			}
		}
	}

	private showError(error?: string | null) {
		this.querySelector('.error')!.textContent = error || ''
		this.classList.toggle('has-error', !!error)
	}

	isActionShown(detail: TaskActionDetail) {
		let hasFilter = false, result = true
		if (detail.filterStates) {
			hasFilter = true
			if (!detail.filterStates.includes(this.data.state)) result = false
		}
		if (detail.filterCanResume !== undefined) {
			hasFilter = true
			if ((this.data.canResume !== false) !== detail.filterCanResume)
				result = false // this.data.canResume default to true
		}
		return hasFilter ? result : 'no-filter'
	}

	callAction(key: string, shiftKey: boolean) {
		if (shiftKey) key = taskActionsObject[key].shift || key
		void (this as any)['action_' + key]()
	}

	action_start() { void backgroundRemote.callTaskMethod(this.taskId, 'start') }
	action_pause() { void backgroundRemote.callTaskMethod(this.taskId, 'pause') }
	action_stop() {
		if (this.progress.currentSize && !confirm(M.confirmPauseIsStop)) return
		this.action_pause()
	}

	async action_openFile() {
		if (this.data.state !== 'completed') return
		const res = await backgroundRemote.openTaskFile(this.taskId)
		if (!res || !res.ok) {
			this.showError(res && res.code && res.code !== 'FILE_NOT_FOUND' ? res.error : M.deleted)
		}
	}
	async action_openContainingFolder() {
		const res = await backgroundRemote.revealTaskFile(this.taskId)
		if (!res || !res.ok) {
			this.showError(res && res.code && res.code !== 'FILE_NOT_FOUND' ? res.error : M.deleted)
		}
	}

	action_copyLink() { void navigator.clipboard!.writeText(this.data.url) }

	action_openReferrer() {
		if (!this.data.referrer) return
		void browser.tabs.create({ url: this.data.referrer })
	}

	action_viewLogs() {
		const url = new URL(browser.runtime.getURL('/dialog/logs.html'))
		url.searchParams.set('id', '' + this.taskId)
		void browser.tabs.create({ url: url.href })
	}

	action_edit() {
		if (panelEditModal) {
			void panelEditModal.open(this.taskId, this.data)
			return
		}
		const url = new URL(browser.runtime.getURL('dialog/edit.html'))
		url.searchParams.set('id', '' + this.taskId)
		void backgroundRemote.openPopupWindow(url.href)
	}

	action_reset() {
		if (this.progress.currentSize && !confirm(M.confirmReset)) return
		void backgroundRemote.callTaskMethod(this.taskId, 'reset')
	}

	action_remove() {
		if (shouldConfirmRemoveTask(this.data.state, confirmationFlags) && !confirm(M.confirmRemove)) return
		void backgroundRemote.callTaskMethod(this.taskId, 'remove')
	}

	async action_deleteFile() {
		if (this.data.state === 'completed') {
			if (shouldConfirmDeleteFile(this.data.state, confirmationFlags) && !confirm(M.confirmDeleteFile)) return
			const res = await backgroundRemote.deleteTaskFile(this.taskId)
			if (res && res.ok) return
			if (res && res.code !== 'FILE_NOT_FOUND') {
				this.showError(res.error)
				return
			}
		}
		this.action_remove()
	}
}
customElements.define('x-task', XTaskElement)

export class TaskSyncRemote {
	private initialized = false
	private readonly pendingProgress = new Map<number, TaskProgress>()
	private progressTimer?: number

	init(value: TaskSyncBootstrapItem[]) {
		if (this.initialized) return
		this.initialized = true
		for (const { id, data, progress } of value)
			XTaskElement.appendTask(new XTaskElement().init(id, data, progress), false)
		XTaskElement.updateEmptyFilteredState()
	}

	create(id: number, data: TaskData, atTop: boolean) {
		if (!this.initialized) return
		XTaskElement.appendTask(new XTaskElement().init(id, data), atTop)
		XTaskElement.updateEmptyFilteredState()
	}

	update(id: number, data: Partial<TaskData>) {
		const task = XTaskElement.get(id)
		if (!task) return
		if (data.state !== undefined || data.totalSize !== undefined || 'filename' in data || 'url' in data) {
			const pending = this.pendingProgress.get(id)
			if (pending) {
				this.pendingProgress.delete(id)
				task.updateProgress(pending)
			}
		}
		task.update(data)
	}

	progress(id: number, value: TaskProgress) {
		const task = XTaskElement.get(id)
		if (!task) return

		// A message may update only some chunks. Merge those before replacing the totals.
		const buffered = value.reset ? undefined : this.pendingProgress.get(id)
		const progress = buffered
			? { ...value, items: Object.assign(buffered.items, value.items) }
			: value
		if (value.reset || task.data.state !== 'downloading') {
			this.pendingProgress.delete(id)
			task.updateProgress(progress)
			return
		}

		this.pendingProgress.set(id, buffered ? progress : { ...progress, items: { ...progress.items } })
		this.progressTimer ??= window.setTimeout(() => {
			this.progressTimer = undefined
			for (const [taskId, pending] of this.pendingProgress)
				XTaskElement.get(taskId)?.updateProgress(pending)
			this.pendingProgress.clear()
		}, progressRenderIntervalMs)
	}

	remove(id: number) {
		this.pendingProgress.delete(id)
		panelEditModal?.handleTaskRemoved(id)
		const task = XTaskElement.get(id)
		if (task) task.remove()
	}

	async isAlive() { return true }
	activateTab!: () => Promise<boolean>
	activateWindow!: () => Promise<boolean>
	reloadFilenameSearch() { return reloadFilenameSearch() }
}
registerRemoteHandler(new TaskSyncRemote)

const isToolbarPopup = Boolean(
	typeof browser.extension?.getViews === 'function' &&
	browser.extension.getViews({ type: 'popup' }).includes(window)
)
if (isToolbarPopup) {
	document.documentElement.dataset.panelMode = 'popup'
}
browser.windows.getCurrent().then(async ({ type }) => {
	const tab = await browser.tabs.getCurrent()
	document.documentElement.dataset.panelMode = detectPanelMode(type, Boolean(tab), isToolbarPopup)
	const activate = async () => {
		const currentTab = await browser.tabs.getCurrent()
		if (currentTab?.id !== undefined) {
			void browser.tabs.update(currentTab.id, { active: true })
		}
		if (currentTab?.windowId !== undefined) {
			const win = await browser.windows.get(currentTab.windowId)
			void browser.windows.update(currentTab.windowId, buildActivateWindowUpdate(win?.state))
		}
		return true
	}
	if (type === 'normal' && tab /* not sidebar */)
		TaskSyncRemote.prototype.activateTab = activate
	if (type === 'popup') TaskSyncRemote.prototype.activateWindow = activate
})

void backgroundRemote.requestTaskSyncInit()

document.getElementById('create')!.addEventListener('click', () => {
	backgroundRemote.openPopupWindow('../dialog/create.html')
})

document.getElementById('import')!.addEventListener('click', () => {
	backgroundRemote.openPopupWindow('../dialog/create.html?convert=1')
})

document.getElementById('select-all')!.addEventListener('click', () => {
	XTaskElement.toggleSelectAll()
})

startSelectedBtn?.addEventListener('click', () => {
	for (const t of XTaskElement.getSelected()) {
		if (t.isActionShown(taskActionsObject['start'])) {
			void backgroundRemote.callTaskMethod(t.taskId, 'start')
		}
	}
})

pauseSelectedBtn?.addEventListener('click', () => {
	const tasks = XTaskElement.getSelected().filter(t =>
		t.isActionShown(taskActionsObject['pause']) ||
		t.isActionShown(taskActionsObject['stop']))
	if (tasks.some(t => t.isActionShown(taskActionsObject['stop'])
		&& t.progress.currentSize))
		if (!confirm(M.confirmPauseIsStop))
			return
	for (const t of tasks) void backgroundRemote.callTaskMethod(t.taskId, 'pause')
})

removeSelectedBtn?.addEventListener('click', () => {
	const tasks = XTaskElement.getSelected()
	if (shouldConfirmRemoveTasks(tasks.map(t => t.data.state), confirmationFlags))
		if (!confirm(M.confirmRemove))
			return
	for (const t of tasks) void backgroundRemote.callTaskMethod(t.taskId, 'remove')
})

clearSelectionBtn?.addEventListener('click', () => {
	XTaskElement.clearSelection()
})

for (const chip of stateFilterChips) {
	chip.addEventListener('click', () => {
		const next = (chip.dataset.stateFilter || 'all') as TaskStateFilter
		if (next === activeFilterState) return
		for (const c of stateFilterChips) {
			c.setAttribute('aria-pressed', c === chip ? 'true' : 'false')
		}
		XTaskElement.applyFilter(undefined, next)
	})
}

function isEditableElement(target: EventTarget | null): boolean {
	if (!(target instanceof Element)) return false
	if (target instanceof HTMLElement && target.isContentEditable) return true
	return Boolean(target.closest('input, textarea, select'))
}

document.addEventListener('keydown', event => {
	const action = getSelectionShortcutAction({
		key: event.key,
		ctrlKey: event.ctrlKey,
		metaKey: event.metaKey,
		altKey: event.altKey,
		shiftKey: event.shiftKey,
		enableTaskSelection: XTaskElement.isSelectionEnabled(),
		hasSelection: XTaskElement.getSelected().length > 0,
		isEditModalOpen: Boolean(editModalEl && !editModalEl.hidden),
		isEditableTarget: isEditableElement(event.target),
		isFilterInputFocused: document.activeElement === filterElements?.input,
		isFilterHistoryOpen: Boolean(taskFilter?.isHistoryOpen()),
	})
	if (action === 'select-all') {
		event.preventDefault()
		XTaskElement.selectAllVisible()
	} else if (action === 'clear-selection') {
		event.preventDefault()
		XTaskElement.clearSelection()
	}
})

document.getElementById('toolbar')!.addEventListener('click', event => {
	const target = event.target as Element | null
	if (target?.closest('button') && !target.closest('#task-filter') && taskFilter?.getQuery().trim()) {
		void taskFilter.commitCurrentQuery()
	}
}, true)

const filterElements = getPanelFilterElements(document)
const taskFilter = filterElements
	? createPanelFilterController(filterElements, keywords => {
		XTaskElement.applyFilter(keywords)
	})
	: undefined

document.getElementById('clear-completed-tasks')!.addEventListener('click', () => {
	XTaskElement.getVisible().filter(t => t.data.state === 'completed')
		.forEach(t => void backgroundRemote.callTaskMethod(t.taskId, 'remove'))
})

document.getElementById('clear-failed-tasks')!.addEventListener('click', () => {
	const tasks = () => XTaskElement.getVisible().filter(t => t.data.state === 'failed')
	if (!tasks().length || (!confirmationFlags.skipConfirmRemoveTask && !confirm(M.confirmRemove))) return
	tasks().forEach(t => backgroundRemote.callTaskMethod(t.taskId, 'remove'))
})

document.getElementById('open-history')!.addEventListener('click', () => {
	void (async () => {
		const historyUrl = browser.runtime.getURL('/history/history.html')
		const existingTabs = await browser.tabs.query({ url: historyUrl })
		const existing = existingTabs[0]
		if (existing && existing.id !== undefined) {
			await browser.tabs.update(existing.id, { active: true })
			if (existing.windowId !== undefined) {
				await browser.windows.update(existing.windowId, { focused: true })
			}
		} else {
			await browser.tabs.create({ url: historyUrl })
		}
		if (!await browser.tabs.getCurrent()) window.close()
	})()
})

document.querySelector('#options')!.addEventListener('click', async () => {
	backgroundRemote.openOptions()
	if (!await browser.tabs.getCurrent()) window.close() // close browserAction popup
})

document.getElementById('firefox-75-warning-dismiss')!.addEventListener('click',
	async () => {
		await remoteSettings.set({ firefox75WarningDismissed: true })
		document.getElementById('firefox-75-warning')!.hidden = true
	})

document.getElementById('open-helper-options')!.addEventListener('click', async () => {
	backgroundRemote.openOptions()
	if (!await browser.tabs.getCurrent()) window.close()
})

void backgroundRemote.getHelperStatus().then(helperStatus => {
	if (!helperStatus || !helperStatus.available)
		document.getElementById('native-helper-unavailable')!.hidden = false
}).catch(() => { })
void backgroundRemote.isStorageAvailable().then(storageAvailable => {
	if (!storageAvailable)
		document.getElementById('no-storage-access')!.hidden = false
}).catch(() => { })
void backgroundRemote.isConnectionAPIAvailable().then(connectionAvailable => {
	if (!connectionAvailable)
		document.getElementById('connection-api-unavailable')!.hidden = false
}).catch(() => { })
void remoteSettings.get('firefox75WarningDismissed').then(warningDismissed => {
	if (!warningDismissed)
		document.getElementById('firefox-75-warning')!.hidden = false
}).catch(() => { })

let filenameSearchMenuItems:
	import('../background/filename-search').FilenameSearchMenuItem[] = []
async function reloadFilenameSearch() {
	filenameSearchMenuItems = await backgroundRemote.filenameSearchMenuItems()
	searchFilenameButton.hidden = !filenameSearchMenuItems.length
	if (!searchFilenameButton.hidden)
		searchFilenameButton.title = filenameSearchMenuItems[0].title
}
void reloadFilenameSearch()

searchFilenameButton.addEventListener('click', () => {
	if (!filenameSearchMenuItems.length) return
	void backgroundRemote.searchFilename(
		XTaskElement.getSelected().map(v => v.taskId),
		filenameSearchMenuItems[0].url)
})

let contextMenuTarget: Element | undefined = undefined
let contextMenuTask: XTaskElement | null = null
let contextMenuSearch: Element | null
const contextMenuEventProcessed = new WeakSet<Event>()

document.body.addEventListener('contextmenu', event => {
	const target = event.target as Element
	if (!target || editModalEl?.contains(target) || target.closest('#task-filter-input')) return

	browser.menus.overrideContext({ showDefaults: false })
	contextMenuTarget = undefined

	contextMenuTask = target.closest('.task') as XTaskElement | null
	if (contextMenuTask) contextMenuTarget = contextMenuTask
	const menuTargets = resolveContextMenuTargets(contextMenuTask, XTaskElement.getSelected())
	for (const [key, detail] of taskActions) {
		let visible = false
		if (menuTargets.length) {
			if (typeof key === 'string') {
				visible = menuTargets.some(t => !!t.isActionShown(detail))
			} else visible = true
		}
		void browser.menus.update(taskActionPrefix + key, { visible })
	}

	contextMenuSearch = target.closest('#search-filename')
	if (contextMenuSearch) contextMenuTarget = contextMenuSearch
	for (const { id } of filenameSearchMenuItems) {
		void browser.menus.update(id, { visible: !!contextMenuSearch })
	}

	void browser.menus.refresh()
	if (!contextMenuTarget) event.preventDefault()
	contextMenuEventProcessed.add(event)
}, true)

for (const node of document.querySelectorAll('.context-menu-disabler')) {
	node.addEventListener('contextmenu', event => {
		if (!contextMenuEventProcessed.has(event)) event.preventDefault()
	})
}

browser.menus.onClicked.addListener(({ targetElementId, menuItemId }) => {
	if (targetElementId === undefined) return
	let target = browser.menus.getTargetElement(targetElementId)
	if (!target || !(target instanceof Element)) return
	const targetHTML = target instanceof SVGElement && target.ownerSVGElement ?
		target.ownerSVGElement : target
	if (!contextMenuTarget || !contextMenuTarget.contains(targetHTML)) return

	if (typeof menuItemId !== 'string') return
	if (menuItemId.startsWith(taskActionPrefix) && contextMenuTask) {
		const key = menuItemId.slice(taskActionPrefix.length)
		const detail = taskActionsObject[key]
		const targets = resolveContextMenuTargets(contextMenuTask, XTaskElement.getSelected())
		const eligible = targets.filter(t => !!t.isActionShown(detail))
		if (eligible.length === 1) {
			eligible[0].callAction(key, false)
		} else if (eligible.length > 1) {
			if (key === 'remove') {
				if (shouldConfirmRemoveTasks(eligible.map(t => t.data.state), confirmationFlags) &&
					!confirm(M.confirmRemove)) return
				for (const t of eligible) void backgroundRemote.callTaskMethod(t.taskId, 'remove')
			} else if (key === 'stop') {
				if (eligible.some(t => t.progress.currentSize) && !confirm(M.confirmPauseIsStop)) return
				for (const t of eligible) void backgroundRemote.callTaskMethod(t.taskId, 'pause')
			} else if (key === 'reset') {
				if (eligible.some(t => t.progress.currentSize) && !confirm(M.confirmReset)) return
				for (const t of eligible) void backgroundRemote.callTaskMethod(t.taskId, 'reset')
			} else {
				for (const t of eligible) t.callAction(key, false)
			}
		}
	} else if (menuItemId.startsWith(filenameSearchPrefix) && contextMenuSearch) {
		const item = filenameSearchMenuItems.find(v => v.id === menuItemId)
		if (item) void backgroundRemote.searchFilename(
			XTaskElement.getSelected().map(v => v.taskId), item.url)
	}
})