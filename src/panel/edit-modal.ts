import { backgroundRemote, getPlatformOS } from "../common/common.js";
import {
	EDIT_DIALOG_SETTINGS_KEYS, EditDialogSettings, remoteSettings, Settings,
} from "../common/settings.js";
import { TaskData } from "../common/task-data.js";
import {
	bindEditFormActions,
	createFilenameSuggestionsUpdater,
	EditSuggestionInitData,
	populateExistingTaskForm,
} from "../dialog/edit.js";
import "../dialog/task-form.js";
import { TaskFormElement } from "../dialog/task-form.js";

const EDIT_MODAL_SETTINGS_SET = new Set<string>(EDIT_DIALOG_SETTINGS_KEYS)

async function loadPanelEditContext(): Promise<EditSuggestionInitData> {
	try {
		const initData = await backgroundRemote.getEditDialogInitData()
		if (initData) return initData
	} catch { }

	const [loadedSettings, os] = await Promise.all([
		remoteSettings.load(EDIT_DIALOG_SETTINGS_KEYS as unknown as (keyof Settings)[]).catch(() => new Settings()),
		getPlatformOS().catch(() => 'win' as const),
	])
	let fallbackEncoding = 'UTF-8'
	if (loadedSettings.legacyFilenameDetectNonStandardURLEncoded && !loadedSettings.legacyFilenameEncoding) {
		fallbackEncoding = await backgroundRemote.getFallbackEncoding().catch(() => 'UTF-8')
	}
	return { settings: loadedSettings, os, fallbackEncoding }
}

export function createPanelEditModal(modal: HTMLElement) {
	const taskForm = modal.querySelector('.task-form') as TaskFormElement
	const submitButton = taskForm.querySelector('.submit') as HTMLButtonElement | null
	const closeButton = modal.querySelector('.modal-close') as HTMLButtonElement | null
	const urlInput = taskForm.querySelector<HTMLInputElement>('[data-key="url"]')!
	const referrerInput = taskForm.querySelector<HTMLInputElement>('[data-key="referrer"]')!

	let cachedContext: EditSuggestionInitData | undefined
	let inFlightContext: Promise<EditSuggestionInitData> | undefined
	let formInitialized = false
	let suggestions: ReturnType<typeof createFilenameSuggestionsUpdater> | undefined
	let isReady = false
	let activeTaskId: number | undefined
	let openRequestId = 0

	const ensureContext = () => {
		if (cachedContext) return Promise.resolve(cachedContext)
		if (!inFlightContext) {
			inFlightContext = loadPanelEditContext().then(ctx => {
				cachedContext = ctx
				inFlightContext = undefined
				return ctx
			})
		}
		return inFlightContext
	}

	// Preload once in background so Edit clicks are synchronous
	void ensureContext()

	const onStorageChanged = (
		changes: Record<string, browser.storage.StorageChange>,
		areaName: string,
	) => {
		if (areaName !== 'local') return
		if (!Object.keys(changes).some(k => EDIT_MODAL_SETTINGS_SET.has(k))) return
		if (!cachedContext) {
			inFlightContext = undefined
			return
		}
		const nextSettings = { ...cachedContext.settings }
		for (const [k, change] of Object.entries(changes)) {
			if (EDIT_MODAL_SETTINGS_SET.has(k)) {
				;(nextSettings as Record<string, unknown>)[k] = change.newValue
			}
		}
		cachedContext = { ...cachedContext, settings: nextSettings }
		if (changes.legacyFilenameDetectNonStandardURLEncoded || changes.legacyFilenameEncoding) {
			cachedContext = undefined
			inFlightContext = undefined
			void ensureContext()
		}
	}
	browser.storage.onChanged.addListener(onStorageChanged)

	const { onKeyDown: onEnterKeyDown } = bindEditFormActions(
		taskForm,
		submitButton,
		() => !modal.hidden && isReady,
	)

	const close = () => {
		openRequestId++
		isReady = false
		activeTaskId = undefined
		const active = (document as { activeElement?: Node | null }).activeElement as HTMLElement | null
		if (active && modal.contains?.(active)) active.blur?.()
		suggestions?.clear()
		if (formInitialized) taskForm.resetForTaskLoad()
		modal.hidden = true
		document.body?.classList?.remove('editing-task')
	}

	const onKeyDown = (event: KeyboardEvent) => {
		if (modal.hidden) return
		if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
			event.preventDefault()
			close()
			return
		}
		onEnterKeyDown(event)
	}
	document.addEventListener('keydown', onKeyDown)

	modal.addEventListener('click', event => {
		if (event.target === modal) close()
	})
	closeButton?.addEventListener('click', close)

	const open = async (taskId: number, data: TaskData) => {
		const reqId = ++openRequestId
		const context = cachedContext ?? await ensureContext()
		if (reqId !== openRequestId) return

		if (!formInitialized) {
			formInitialized = true
			taskForm.init({
				os: context.os,
				showAddPaused: false,
				onClose: close,
				collapsedStorageKey: 'networkOptionsCollapsed./dialog/edit.html',
			})
			taskForm.enableFilenamePresetMemory('filenamePreset./dialog/edit.html')
			suggestions = createFilenameSuggestionsUpdater(taskForm, urlInput, referrerInput)
		} else {
			taskForm.resetForTaskLoad()
		}

		activeTaskId = taskId
		populateExistingTaskForm(taskForm, taskId, data, context, suggestions!.update)
		isReady = true
		const isReadonly = taskForm.classList.contains('readonly')
		if (submitButton) submitButton.disabled = isReadonly
		modal.hidden = false
		document.body?.classList?.add('editing-task')
		if (isReadonly) closeButton?.focus?.()
		else if (submitButton && !submitButton.disabled) submitButton.focus?.()
	}

	return {
		open,
		close,
		handleTaskRemoved(id: number) {
			if (activeTaskId === id) close()
		},
		get activeTaskId() { return activeTaskId },
		cleanup() {
			browser.storage.onChanged.removeListener(onStorageChanged)
			document.removeEventListener('keydown', onKeyDown)
			close()
		},
	}
}
