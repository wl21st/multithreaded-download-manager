import { escapeFilenameControls } from "../background/filename.js";
import { applyI18n, applyI18nAttr, M } from "../util/webext/i18n.js";
import "./task-form.js";
import { TaskFormElement } from "./task-form.js";
import {
	backgroundRemote, closeWindow, escToCloseWindow, formatSize, getPlatformOS,
} from "../common/common.js";
import { TaskData } from "../common/task-data.js";
import {
	EditDialogSettings, NETWORK_OPTIONS_KEYS, remoteSettings, Settings,
} from "../common/settings.js";
import { decodeURLFilename } from "../common/filename-encoding.js";
import { buildFilenameTemplateSuggestions, BuildFilenameSuggestionsOptions } from "../common/filename-template.js";
import type { EditDialogInitData } from "../background/background.js";

export type EditSuggestionInitData = Pick<EditDialogInitData, 'settings' | 'os' | 'fallbackEncoding'>

export function bindEditFormActions(
	taskForm: TaskFormElement,
	submitButton: HTMLButtonElement | null,
	isReady: () => boolean,
) {
	const focusSubmitIfAllowed = () => {
		if (!isReady() || !submitButton || submitButton.disabled || taskForm.classList.contains('readonly')) return
		const active = (document as { activeElement?: Element | null }).activeElement
		if (!active || active === (document as { body?: Element | null }).body) {
			submitButton.focus?.()
		}
	}

	const triggerDefaultSubmit = () => {
		if (!isReady() || !submitButton || submitButton.disabled || taskForm.classList.contains('readonly')) return
		const formAny = taskForm as unknown as { requestSubmit?: (submitter?: HTMLElement) => void }
		if (typeof formAny.requestSubmit === 'function') {
			formAny.requestSubmit(submitButton)
		} else {
			submitButton.click()
		}
	}

	const onKeyDown = (event: KeyboardEvent) => {
		if (event.key !== 'Enter') return
		if (event.defaultPrevented || event.isComposing ||
			event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
		if (!isReady() || taskForm.classList.contains('readonly')) return
		if (!submitButton || submitButton.disabled) return
		const target = event.target as HTMLElement | null
		if (target?.closest?.('button, a, summary, textarea')) return
		if (target?.closest?.('input')) return
		event.preventDefault()
		triggerDefaultSubmit()
	}

	return { focusSubmitIfAllowed, triggerDefaultSubmit, onKeyDown }
}

export function createFilenameSuggestionsUpdater(
	taskForm: TaskFormElement,
	urlInput: HTMLInputElement,
	referrerInput: HTMLInputElement,
) {
	let currentSource: BuildFilenameSuggestionsOptions = {}
	let currentIsNewTask = false
	let currentInitData: EditSuggestionInitData | undefined
	let useTopSuggestion = false

	const refresh = () => {
		if (!currentInitData) return
		const { settings, os, fallbackEncoding } = currentInitData
		const url = urlInput.value
		const sameUrl = url === currentSource.url
		const prefilledFilename = sameUrl || !currentIsNewTask ? currentSource.prefilledFilename : undefined
		const suggestions = url && urlInput.checkValidity() ? buildFilenameTemplateSuggestions({
			...currentSource,
			url,
			referrer: referrerInput.value,
			substituteFilename: sameUrl ? currentSource.substituteFilename : undefined,
			prefilledFilename,
			rememberedPresetId: taskForm.getRememberedFilenamePreset(),
			defaultTemplate: settings.filenameTemplate,
			missingTitleMode: settings.filenameMissingTitleMode,
			decodeURIComponentFn: value => decodeURLFilename(value, settings, fallbackEncoding),
			os,
		}) : []
		taskForm.setFilenameSuggestions(suggestions, { defaultToTop: useTopSuggestion })
		if (useTopSuggestion && !suggestions.length) taskForm.setFilenameTemplate(prefilledFilename ?? '')

		if (currentIsNewTask) {
			const top = suggestions[0]
			const original = prefilledFilename && top &&
				prefilledFilename !== top.template && prefilledFilename !== top.resolved
				? escapeFilenameControls(prefilledFilename) : ''
			taskForm.querySelector<HTMLElement>('.original-filename-label')!.hidden = !original
			taskForm.querySelector('.original-filename')!.textContent = original
		}
	}

	const markEdited = () => { useTopSuggestion = false }
	taskForm.querySelector('[data-key="filenameTemplate"]')!.addEventListener('input', markEdited)
	for (const select of taskForm.querySelectorAll('.filename-template-tools select, .filename-suggestion-select'))
		select.addEventListener('change', markEdited)
	urlInput.addEventListener('input', refresh)
	referrerInput.addEventListener('input', refresh)

	return {
		update(
			source: BuildFilenameSuggestionsOptions,
			isNewTask: boolean,
			initData: EditSuggestionInitData,
		) {
			currentSource = source
			currentIsNewTask = isNewTask
			currentInitData = initData
			useTopSuggestion = isNewTask
			refresh()
		},
		clear() {
			currentInitData = undefined
			useTopSuggestion = false
		},
	}
}

export function showTaskFormFileSize(taskForm: TaskFormElement, size: number) {
	taskForm.querySelector('.file-size-value')!.textContent = formatSize(size)
	const label = taskForm.querySelector<HTMLElement>('.file-size-label')!
	label.hidden = false
	label.removeAttribute('hidden')
}

export function populateExistingTaskForm(
	taskForm: TaskFormElement,
	taskId: number,
	data: TaskData,
	initData: EditSuggestionInitData,
	updateSuggestions: (
		source: BuildFilenameSuggestionsOptions,
		isNewTask: boolean,
		initData: EditSuggestionInitData,
	) => void,
) {
	taskForm.classList.add('editing')
	taskForm.submitData = () => { }
	taskForm.loadFromTaskData(data)
	if (data.totalSize !== undefined) showTaskFormFileSize(taskForm, data.totalSize)

	const destValue = data.completedFilePath || data.destination?.realRoot || data.destination?.rootPath
	if (destValue) {
		const destLabel = taskForm.querySelector<HTMLElement>('.destination-label')!
		destLabel.hidden = false
		destLabel.removeAttribute('hidden')
		taskForm.querySelector('.destination-value')!.textContent = destValue
	}
	if (data.canResume === false && !data.finalizationReady) taskForm.classList.add('no-range')

	const original = data.filenameMetadata?.name || data.originalFilename
	if (original && original !== data.filename) {
		const origLabel = taskForm.querySelector<HTMLElement>('.original-filename-label')!
		origLabel.hidden = false
		origLabel.removeAttribute('hidden')
		taskForm.querySelector('.original-filename')!.textContent = escapeFilenameControls(original)
	}
	if (data.finalizationReady && data.state === 'failed') {
		const recovery = taskForm.querySelector<HTMLElement>('.save-recovery')!
		recovery.hidden = false
		recovery.removeAttribute('hidden')
		for (const input of taskForm.querySelectorAll('[data-key]') as NodeListOf<HTMLInputElement>)
			if (input.dataset.key !== 'filenameTemplate') input.readOnly = true
	}
	if (TaskData.isEditable(data)) {
		taskForm.duplicateOverrideMessage = 'duplicateApplyAnyway'
		taskForm.submitData = async (_dataList, formObj, admissionOptions) => {
			const result = await backgroundRemote.editTaskData(taskId, formObj, admissionOptions)
			if (result?.outcome === 'duplicate' || result?.outcome === 'failed') return [result]
			return []
		}
		updateSuggestions({
			url: data.url,
			tabTitle: data.tabTitle,
			substituteFilename: data.substituteFilename,
			prefilledFilename: data.filenameTemplate,
			text: data.text,
			inum: data.inum,
			creationDate: data.creationDate ? new Date(data.creationDate) : undefined,
		}, false, initData)
	} else {
		for (const input of taskForm.querySelectorAll('[data-key]'))
			(input as HTMLInputElement).readOnly = true
		for (const select of taskForm.querySelectorAll('.filename-template-tools select, .filename-suggestion-select'))
			(select as HTMLSelectElement).disabled = true
		taskForm.classList.add('readonly')
	}
}

async function loadEditInitData(
	taskId: number | undefined,
	portName: string | null,
): Promise<EditDialogInitData> {
	try {
		const initData = await backgroundRemote.getEditDialogInitData(taskId)
		if (initData) return initData
	} catch { }

	const keys: (keyof EditDialogSettings)[] = [
		'showAddPaused',
		'filenameTemplate',
		'filenameMissingTitleMode',
		'legacyFilenameDetectURLEncoded',
		'legacyFilenameDetectNonStandardURLEncoded',
		'legacyFilenameEncoding',
		...(taskId === undefined ? [...NETWORK_OPTIONS_KEYS, 'rememberLastNetworkOptions'] as const : []),
		...(portName ? ['monitorDownloadShowBuiltinActions'] as const : []),
	]
	const [loadedSettings, os, taskData] = await Promise.all([
		remoteSettings.load(keys as (keyof Settings)[]).catch(() => new Settings()),
		getPlatformOS().catch(() => 'win' as const),
		taskId !== undefined ? backgroundRemote.getTaskData(taskId) : Promise.resolve(undefined),
	])
	let fallbackEncoding = 'UTF-8'
	if (loadedSettings.legacyFilenameDetectNonStandardURLEncoded && !loadedSettings.legacyFilenameEncoding) {
		fallbackEncoding = await backgroundRemote.getFallbackEncoding().catch(() => 'UTF-8')
	}
	return {
		taskData,
		settings: loadedSettings,
		os,
		fallbackEncoding,
	}
}

export async function initEditDialog(href = location.href) {
	applyI18n()
	applyI18nAttr('placeholder')
	applyI18nAttr('title')
	escToCloseWindow()

	const taskForm = document.querySelector('.task-form') as TaskFormElement
	const submitButton = taskForm.querySelector('.submit') as HTMLButtonElement | null
	const failure = document.getElementById('edit-init-failure')
	const failureCloseButton = failure?.querySelector('button')
	failureCloseButton?.addEventListener('click', () => { void closeWindow() })

	let formReady = false
	taskForm.classList.add('initializing')
	taskForm.hidden = true
	if (submitButton) submitButton.disabled = true

	const { focusSubmitIfAllowed, onKeyDown } = bindEditFormActions(
		taskForm,
		submitButton,
		() => formReady,
	)
	document.addEventListener('keydown', onKeyDown)
	const controller = {
		taskForm,
		cleanup: () => {
			(document as { removeEventListener?: (type: string, fn: (e: KeyboardEvent) => void) => void })
				.removeEventListener?.('keydown', onKeyDown)
		},
	}

	const { searchParams } = new URL(href)
	const taskId = searchParams.get('id') ? Number(searchParams.get('id')) : undefined
	const tabTitle = (searchParams.get('tabTitle') || '').trim() || undefined
	const prefilledTemplate = searchParams.has('filenameTemplate') ? searchParams.get('filenameTemplate')! : undefined
	const substituteFilename = searchParams.get('substituteFilename') || undefined
	const portName = searchParams.get('portName')
	const transferUrl = searchParams.get('url')
	const submittedUrl = portName ? searchParams.get('submittedUrl') : null
	const urlInput = taskForm.querySelector<HTMLInputElement>('[data-key="url"]')!
	const referrerInput = taskForm.querySelector<HTMLInputElement>('[data-key="referrer"]')!

	try {
		const monitorPort = portName ? browser.runtime.connect(undefined, { name: portName }) : undefined
		if (monitorPort) taskForm.classList.add('monitor')

		taskForm.enableFilenamePresetMemory('filenamePreset./dialog/edit.html')

		if (transferUrl !== null) urlInput.value = transferUrl
		if (searchParams.has('referrer')) {
			referrerInput.value = searchParams.get('referrer')!
			if (!referrerInput.checkValidity()) referrerInput.value = ''
		}

		const initData = await loadEditInitData(taskId, portName)
		if (taskId !== undefined && !initData.taskData) {
			void closeWindow()
			return controller
		}
		taskForm.init({
			os: initData.os,
			showAddPaused: initData.settings.showAddPaused,
		})
		const suggestions = createFilenameSuggestionsUpdater(taskForm, urlInput, referrerInput)

		if (monitorPort) {
			const showBuiltinActions = Boolean(initData.settings.monitorDownloadShowBuiltinActions)
			for (const type of ['default', 'open', 'save'] as const) {
				const button = taskForm.getElementsByClassName(
					`continue-${type}`)[0] as HTMLButtonElement
				button.addEventListener('click', () => {
					monitorPort.postMessage({
						action: 'continue', type,
						filenameTemplate: (taskForm.querySelector(
							`[data-key="filenameTemplate"]`) as HTMLInputElement).value
					})
					void closeWindow()
				})
				if (type !== 'default' && !showBuiltinActions) {
					button.hidden = true
				}
			}
		}

		if (taskId !== undefined) {
			populateExistingTaskForm(taskForm, taskId, initData.taskData!, initData, suggestions.update)
		} else {
			if (searchParams.get('ignoreHistory') === '1') {
				taskForm.setIgnoreHistory(true)
			}
			await taskForm.loadDefaultNetworkOptions(initData.settings)
			const initialUrl = urlInput.value
			suggestions.update({
				url: initialUrl, tabTitle, substituteFilename, prefilledFilename: prefilledTemplate,
			}, true, initData)
			const monitoredData = {
				...(submittedUrl ? { submittedUrl } : {}),
				...(substituteFilename ? { substituteFilename } : {}),
			}
			taskForm.getDataList = () => [{
				...(tabTitle ? { tabTitle } : {}),
				...(urlInput.value === initialUrl ? monitoredData : {}),
			}]
		}

		const totalSizeStr = searchParams.get('totalSize')
		if (totalSizeStr && Number.isSafeInteger(Number(totalSizeStr)))
			showTaskFormFileSize(taskForm, Number(totalSizeStr))

		if (Number(searchParams.get('noRange')))
			taskForm.classList.add('no-range')

		formReady = true
		const isReadonly = taskForm.classList.contains('readonly')
		if (submitButton) submitButton.disabled = isReadonly
		taskForm.classList.remove('initializing')
		taskForm.hidden = false
		if (!isReadonly) focusSubmitIfAllowed()
	} catch (error) {
		console.error(error)
		if (failure) failure.hidden = false
		failureCloseButton?.focus()
	}
	return controller
}

if (typeof document !== 'undefined' &&
	typeof document.querySelector === 'function' &&
	document.body?.dataset?.subtitle === 'editDownload' &&
	document.querySelector('.task-form')) {
	void initEditDialog()
}
