import { backgroundRemote, getPlatformOS } from "../common/common.js";
import {
	EDIT_DIALOG_SETTINGS_KEYS, remoteSettings, Settings,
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

async function loadPanelEditContext(refreshSettings: boolean): Promise<EditSuggestionInitData> {
	if (!refreshSettings) {
		try {
			const initData = await backgroundRemote.getEditDialogInitData()
			if (initData) return initData
		} catch { }
	}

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
	let pendingTaskId: number | undefined
	let openRequestId = 0
	let previousFocus: HTMLElement | undefined
	let panelControls: Element[] = []

	const ensureContext = (refreshSettings = false) => {
		if (!inFlightContext) {
			const request = loadPanelEditContext(refreshSettings).then(ctx => {
				if (inFlightContext === request) {
					cachedContext = ctx
					inFlightContext = undefined
				}
				return ctx
			})
			inFlightContext = request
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
		cachedContext = undefined
		inFlightContext = undefined
		// Read storage directly because the background may still be processing this event.
		void ensureContext(true)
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
		pendingTaskId = undefined
		const active = document.activeElement as HTMLElement | null
		if (active && modal.contains(active)) active.blur()
		suggestions?.clear()
		if (formInitialized) taskForm.resetForTaskLoad()
		modal.hidden = true
		document.body?.classList?.remove('editing-task')
		for (const control of panelControls) control.removeAttribute('inert')
		panelControls = []
		previousFocus?.focus()
		previousFocus = undefined
	}

	const onKeyDown = (event: KeyboardEvent) => {
		if (modal.hidden) return
		if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
			event.preventDefault()
			close()
			return
		}
		if (event.key === 'Tab' && !event.defaultPrevented &&
			!event.ctrlKey && !event.altKey && !event.metaKey) {
			// Wrap at the dialog edges, including in Firefox versions without inert.
			const focusable = Array.from(modal.querySelectorAll<HTMLElement>(
				'button, input, select, textarea, a[href], summary, [tabindex]',
			)).filter(el => el.tabIndex >= 0 && !el.matches(':disabled') &&
				el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible')
			const current = focusable.indexOf(document.activeElement as HTMLElement)
			const boundary = event.shiftKey ? 0 : focusable.length - 1
			if (current < 0 || current === boundary) {
				event.preventDefault()
				const next = event.shiftKey ? focusable[focusable.length - 1] : focusable[0]
				next?.focus()
			}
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
		pendingTaskId = taskId
		while (!cachedContext) {
			await ensureContext()
			if (reqId !== openRequestId) return
		}
		const context = cachedContext
		pendingTaskId = undefined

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
		if (modal.hidden) {
			const active = document.activeElement
			previousFocus = active instanceof HTMLElement && active !== document.body ? active : undefined
			panelControls = Array.from(modal.parentElement!.children)
				.filter(el => el !== modal && !el.hasAttribute('inert'))
			for (const control of panelControls) control.setAttribute('inert', '')
		}
		modal.hidden = false
		document.body?.classList?.add('editing-task')
		if (isReadonly) closeButton?.focus?.()
		else if (submitButton && !submitButton.disabled) submitButton.focus?.()
	}

	return {
		open,
		close,
		handleTaskRemoved(id: number) {
			if (activeTaskId === id || pendingTaskId === id) close()
		},
		get activeTaskId() { return activeTaskId },
		cleanup() {
			browser.storage.onChanged.removeListener(onStorageChanged)
			document.removeEventListener('keydown', onKeyDown)
			close()
		},
	}
}
