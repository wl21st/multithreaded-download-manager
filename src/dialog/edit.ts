import { escapeFilenameControls, FilenameOS } from "../background/filename.js";
import { applyI18n, applyI18nAttr } from "../util/webext/i18n.js";
import "./task-form.js";
import { TaskFormElement } from "./task-form.js";
import { backgroundRemote, closeWindow, escToCloseWindow, formatSize } from "../common/common.js";
import { TaskData } from "../common/task-data.js";
import { FilenameMissingTitleMode, remoteSettings } from "../common/settings.js";
import { buildFilenameTemplateSuggestions } from "../common/filename-template.js";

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

	taskForm.enableFilenamePresetMemory('filenamePreset./dialog/edit.html')

	for (const key of ['url', 'referrer'] as const) {
		if (!searchParams.has(key)) continue
		const input = taskForm.querySelector(
			`[data-key="${CSS.escape(key)}"]`) as HTMLInputElement
		input.value = searchParams.get(key)!
		if (key === 'referrer' && !input.checkValidity()) input.value = ''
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
				const suggestions = buildFilenameTemplateSuggestions({
					url: data.url,
					tabTitle: data.tabTitle,
					substituteFilename: data.substituteFilename || data.filenameMetadata?.name,
					prefilledFilename: data.filenameTemplate,
					rememberedPresetId: taskForm.getRememberedFilenamePreset(),
					creationDate: data.creationDate ? new Date(data.creationDate) : undefined,
				})
				taskForm.setFilenameSuggestions(suggestions, { defaultToTop: false })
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

		const urlValue = (taskForm.querySelector('[data-key="url"]') as HTMLInputElement).value
		const rememberedPresetId = taskForm.getRememberedFilenamePreset()
		const applySuggestions = (missingTitleMode: FilenameMissingTitleMode, os: FilenameOS) => {
			const origLabel = taskForm.querySelector('.original-filename-label') as HTMLElement
			const origValue = taskForm.querySelector('.original-filename')!
			origLabel.hidden = true
			origValue.textContent = ''

			const suggestions = buildFilenameTemplateSuggestions({
				url: urlValue,
				tabTitle,
				substituteFilename,
				prefilledFilename: prefilledTemplate,
				rememberedPresetId,
				missingTitleMode,
				os,
			})
			if (suggestions.length) {
				taskForm.setFilenameSuggestions(suggestions, { defaultToTop: true })
				const top = suggestions[0]
				if (prefilledTemplate && prefilledTemplate !== top.template && prefilledTemplate !== top.resolved) {
					origLabel.hidden = false
					origLabel.removeAttribute('hidden')
					origValue.textContent = escapeFilenameControls(prefilledTemplate)
				}
			} else if (prefilledTemplate !== undefined) {
				const input = taskForm.querySelector('[data-key="filenameTemplate"]') as HTMLInputElement
				input.value = prefilledTemplate
				input.dispatchEvent(new Event('input', { bubbles: true }))
			}
		}

		applySuggestions('strip', 'win')

		let userEditedFilename = false
		const markEdited = () => { userEditedFilename = true }
		taskForm.querySelector('[data-key="filenameTemplate"]')!.addEventListener('input', markEdited)
		taskForm.querySelector('.filename-preset-select')?.addEventListener('change', markEdited)
		taskForm.querySelector('.filename-suggestion-select')?.addEventListener('change', markEdited)
		taskForm.querySelector('.filename-placeholder-select')?.addEventListener('change', markEdited)

		void Promise.all([
			remoteSettings.get('filenameMissingTitleMode').catch(() => 'strip' as FilenameMissingTitleMode),
			browser.runtime.getPlatformInfo().then(p => p.os).catch(() => 'win' as FilenameOS),
		]).then(([mode, os]) => {
			if (!userEditedFilename && (mode !== 'strip' || os !== 'win')) {
				applySuggestions(mode, os)
			}
		})
	}

	const totalSizeStr = searchParams.get('totalSize')
	if (totalSizeStr && Number.isSafeInteger(Number(totalSizeStr)))
		showFileSize(Number(totalSizeStr))

	const portName = searchParams.get('portName')
	if (portName) {
		const port = browser.runtime.connect(undefined, { name: portName })
		taskForm.classList.add('monitor')

		const submittedUrl = searchParams.get('submittedUrl')
		if (submittedUrl) {
			const transferUrl = searchParams.get('url')
			const urlInput = taskForm.querySelector('[data-key="url"]') as HTMLInputElement
			taskForm.getDataList = () => [
				urlInput.value === transferUrl ? { submittedUrl } : {},
			]
		}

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

	if (taskId === undefined && tabTitle) {
		const baseGetDataList = taskForm.getDataList
		taskForm.getDataList = () => baseGetDataList().map(item => ({ tabTitle, ...item }))
	}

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
