import { escapeFilenameControls, FilenameOS } from "../background/filename.js";
import { applyI18n, applyI18nAttr } from "../util/webext/i18n.js";
import "./task-form.js";
import { TaskFormElement } from "./task-form.js";
import { backgroundRemote, closeWindow, escToCloseWindow, formatSize } from "../common/common.js";
import { TaskData } from "../common/task-data.js";
import { remoteSettings, Settings } from "../common/settings.js";
import { decodeURLFilename } from "../common/filename-encoding.js";
import { buildFilenameTemplateSuggestions, BuildFilenameSuggestionsOptions } from "../common/filename-template.js";

export async function initEditDialog(href = location.href) {
	applyI18n()
	applyI18nAttr('placeholder')
	applyI18nAttr('title')
	escToCloseWindow()

	const taskForm = document.querySelector('.task-form') as TaskFormElement
	taskForm.init()
	const submitButton = taskForm.querySelector('.submit') as HTMLButtonElement | null

	const focusSubmitIfAllowed = () => {
		if (!submitButton || submitButton.disabled || taskForm.classList.contains('readonly')) return
		const active = (document as { activeElement?: Element | null }).activeElement
		if (!active || active === (document as { body?: Element | null }).body) {
			submitButton.focus?.()
		}
	}

	const triggerDefaultSubmit = () => {
		if (!submitButton || submitButton.disabled || taskForm.classList.contains('readonly')) return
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
		if (taskForm.classList.contains('readonly')) return
		if (!submitButton || submitButton.disabled) return
		const target = event.target as HTMLElement | null
		if (target?.closest?.('button, a, summary, textarea')) return
		if (target?.closest?.('input')) return
		event.preventDefault()
		triggerDefaultSubmit()
	}
	document.addEventListener('keydown', onKeyDown)

	function showFileSize(size: number) {
		taskForm.querySelector('.file-size-value')!.textContent = formatSize(size)
		taskForm.querySelector('.file-size-label')!.removeAttribute('hidden')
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

	taskForm.enableFilenamePresetMemory('filenamePreset./dialog/edit.html')

	if (transferUrl !== null) urlInput.value = transferUrl
	if (searchParams.has('referrer')) {
		referrerInput.value = searchParams.get('referrer')!
		if (!referrerInput.checkValidity()) referrerInput.value = ''
	}

	function showFilenameSuggestions(source: BuildFilenameSuggestionsOptions, isNewTask: boolean) {
		let settings: Readonly<Settings> = new Settings()
		let os: FilenameOS = 'win'
		let fallbackEncoding = 'UTF-8'
		let useTopSuggestion = isNewTask

		const refresh = () => {
			const url = urlInput.value
			const sameUrl = url === source.url
			const prefilledFilename = sameUrl || !isNewTask ? source.prefilledFilename : undefined
			const suggestions = url && urlInput.checkValidity() ? buildFilenameTemplateSuggestions({
				...source,
				url,
				referrer: referrerInput.value,
				substituteFilename: sameUrl ? source.substituteFilename : undefined,
				prefilledFilename,
				rememberedPresetId: taskForm.getRememberedFilenamePreset(),
				defaultTemplate: settings.filenameTemplate,
				missingTitleMode: settings.filenameMissingTitleMode,
				decodeURIComponentFn: value => decodeURLFilename(value, settings, fallbackEncoding),
				os,
			}) : []
			taskForm.setFilenameSuggestions(suggestions, { defaultToTop: useTopSuggestion })
			if (useTopSuggestion && !suggestions.length) taskForm.setFilenameTemplate(prefilledFilename ?? '')

			if (isNewTask) {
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
		refresh()

		void Promise.all([
			remoteSettings.load([
				'filenameTemplate', 'filenameMissingTitleMode', 'legacyFilenameDetectURLEncoded',
				'legacyFilenameDetectNonStandardURLEncoded', 'legacyFilenameEncoding',
			]).catch(() => settings),
			browser.runtime.getPlatformInfo().then(p => p.os).catch(() => os),
		]).then(async ([loadedSettings, platform]) => {
			if (loadedSettings.legacyFilenameDetectNonStandardURLEncoded && !loadedSettings.legacyFilenameEncoding) {
				fallbackEncoding = await backgroundRemote.getFallbackEncoding().catch(() => fallbackEncoding)
			}
			settings = loadedSettings
			os = platform
			refresh()
		})
	}

	if (taskId !== undefined) {
		taskForm.classList.add('editing')
		taskForm.submitData = () => { }

		await backgroundRemote.getTaskData(taskId).then(data => {
			if (!data) { void closeWindow(); return }
			taskForm.loadFromTaskData(data)
			if (data.totalSize !== undefined) showFileSize(data.totalSize)
			const destValue = data.completedFilePath || data.destination?.realRoot || data.destination?.rootPath
			if (destValue) {
				taskForm.querySelector('.destination-label')!.removeAttribute('hidden')
				taskForm.querySelector('.destination-value')!.textContent = destValue
			}
			if (data.canResume === false && !data.finalizationReady) taskForm.classList.add('no-range')

			const original = data.filenameMetadata?.name || data.originalFilename
			if (original && original !== data.filename) {
				taskForm.querySelector('.original-filename-label')!.removeAttribute('hidden')
				taskForm.querySelector('.original-filename')!.textContent = escapeFilenameControls(original)
			}
			if (data.finalizationReady && data.state === 'failed') {
				taskForm.querySelector('.save-recovery')!.removeAttribute('hidden')
				for (const input of taskForm.querySelectorAll('[data-key]') as NodeListOf<HTMLInputElement>)
					if (input.dataset.key !== 'filenameTemplate') input.readOnly = true
			}
			if (TaskData.isEditable(data)) {
				taskForm.submitData = (_dataList, formObj) => {
					void backgroundRemote.editTaskData(taskId, formObj)
				}
				showFilenameSuggestions({
					url: data.url,
					tabTitle: data.tabTitle,
					substituteFilename: data.substituteFilename,
					prefilledFilename: data.filenameTemplate,
					text: data.text,
					inum: data.inum,
					creationDate: data.creationDate ? new Date(data.creationDate) : undefined,
				}, false)
				focusSubmitIfAllowed()
			} else {
				for (const input of taskForm.querySelectorAll('[data-key]'))
					(input as HTMLInputElement).readOnly = true
				for (const select of taskForm.querySelectorAll('.filename-template-tools select, .filename-suggestion-select'))
					(select as HTMLSelectElement).disabled = true
				taskForm.classList.add('readonly')
			}
		})
	} else {
		void taskForm.loadDefaultNetworkOptions()
		const initialUrl = urlInput.value
		showFilenameSuggestions({
			url: initialUrl, tabTitle, substituteFilename, prefilledFilename: prefilledTemplate,
		}, true)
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
		showFileSize(Number(totalSizeStr))

	if (portName) {
		const port = browser.runtime.connect(undefined, { name: portName })
		taskForm.classList.add('monitor')

		const showBuiltinActions = remoteSettings.get('monitorDownloadShowBuiltinActions')
		for (const type of ['default', 'open', 'save'] as const) {
			const button = taskForm.getElementsByClassName(
				`continue-${type}`)[0] as HTMLButtonElement
			button.addEventListener('click', () => {
				port.postMessage({
					action: 'continue', type,
					filenameTemplate: (taskForm.querySelector(
						`[data-key="filenameTemplate"]`) as HTMLInputElement).value
				})
				void closeWindow()
			})
			if (type !== 'default')
				showBuiltinActions.then(v => { if (!v) button.hidden = true })
		}
	}

	if (Number(searchParams.get('noRange')))
		taskForm.classList.add('no-range')

	if (taskId === undefined) {
		focusSubmitIfAllowed()
	}

	return {
		taskForm,
		cleanup: () => {
			(document as { removeEventListener?: (type: string, fn: (e: KeyboardEvent) => void) => void })
				.removeEventListener?.('keydown', onKeyDown)
		},
	}
}

if (typeof document !== 'undefined' &&
	typeof document.querySelector === 'function' &&
	document.querySelector('.task-form') &&
	!document.getElementById('referrer-select')) {
	void initEditDialog()
}
