import { MultithreadedTaskData, TaskData, TaskCreationResult, TaskAdmissionOptions } from "../common/task-data.js";
import {
	backgroundRemote, closeWindow, getPlatformOS,
	movePlatformSubmitButton, movePlatformSubmitButtonWithOS,
} from "../common/common.js";
import {
	remoteSettings, NetworkOptions, NETWORK_OPTIONS_KEYS, Settings
} from "../common/settings.js";
import {
	FILENAME_TEMPLATE_PRESETS,
	FilenameSuggestionCandidate,
	FilenameTemplatePreset,
	hasFilenameTemplateToken,
} from "../common/filename-template.js";
import { M } from "../util/webext/i18n.js";
import { describeDuplicateReasons, formatEntryLabel } from "../common/duplicate-report.js";
import { admissionOptionsFor } from "../common/url-admission.js";

interface DuplicateEntry {
	item: TaskFormItem
	formObj: Partial<TaskData>
	reasons: string[]
}

export type TaskFormSubmissionMode = 'download' | 'paused'
export type TaskFormItem = Partial<TaskData> & { removeSourceDownloadId?: number }
export interface TaskFormInitOptions {
	os?: browser.runtime.PlatformOs
	showAddPaused?: boolean
	onClose?: () => void
	collapsedStorageKey?: string
}
export type PreloadedNetworkOptions = NetworkOptions & {
	rememberLastNetworkOptions?: boolean
}

export class TaskFormElement extends HTMLFormElement {
	private addingPaused = 0
	private submissionMode: TaskFormSubmissionMode = 'download'
	private showAddPausedSetting = false
	private addPausedButton?: HTMLButtonElement
	private presetMemoryKey?: string
	private suppressPresetMemoryUpdate = false
	private syncFilenameControls?: () => void
	private suggestionSelectInitialized = false
	duplicateOverrideMessage: 'duplicateDownloadAnyway' | 'duplicateApplyAnyway' = 'duplicateDownloadAnyway'

	init(options: TaskFormInitOptions = {}) {
		const handleClose = options.onClose ?? closeWindow
		const networkOptions = this.querySelector(
			'.network-options') as HTMLDetailsElement
		const collapsedKey = options.collapsedStorageKey ?? `networkOptionsCollapsed.${location.pathname}`
		networkOptions.open = !Number(localStorage.getItem(collapsedKey))
		networkOptions.addEventListener('toggle', () => {
			localStorage.setItem(collapsedKey, `${Number(!networkOptions.open)}`)
		})

		const submitButton = this.querySelector('.submit') as HTMLButtonElement
		const addPausedButton = this.querySelector('.add-paused') as HTMLButtonElement
		const retryButton = this.querySelector('.retry-failed') as HTMLButtonElement
		const ignoreHistoryCheckbox = this.querySelector<HTMLInputElement>('[data-ignore-history]')
		if (ignoreHistoryCheckbox) ignoreHistoryCheckbox.checked = false
		const failures = this.querySelector<HTMLElement>('.submission-failures')!
		const errorList = this.querySelector('.submission-errors')!
		this.addPausedButton = addPausedButton
		if (options.showAddPaused !== undefined) {
			this.showAddPausedSetting = Boolean(options.showAddPaused)
			this.updateAddPausedButtonVisibility()
		} else {
			this.updateAddPausedButtonVisibility()
			remoteSettings.get('showAddPaused').then(v => {
				this.showAddPausedSetting = Boolean(v)
				this.updateAddPausedButtonVisibility()
			})
		}
		if (options.os !== undefined) {
			movePlatformSubmitButtonWithOS(options.os, addPausedButton, submitButton, submitButton)
		} else {
			void movePlatformSubmitButton(addPausedButton, submitButton, submitButton)
		}

		addPausedButton.addEventListener('click', () => {
			try {
				this.addingPaused++
				submitButton.click()
			} finally { this.addingPaused-- }
		})

		let retryItems: TaskFormItem[] = []
		let retryOptions: Partial<TaskData> = {}
		let retryAdmissionOptions: TaskAdmissionOptions | undefined
		let duplicateEntries: DuplicateEntry[] = []
		const duplicateList = this.querySelector<HTMLUListElement>('.submission-duplicates')!
		const renderDuplicates = () => {
			duplicateList.textContent = ''
			for (const entry of duplicateEntries) {
				const item = document.createElement('li')
				const label = document.createElement('span')
				label.textContent = formatEntryLabel(entry.formObj.url ?? entry.item.url, entry.reasons.join('; '))
				const button = document.createElement('button')
				button.type = 'button'
				button.className = 'download-anyway dialog-button'
				button.textContent = M(this.duplicateOverrideMessage)
				button.addEventListener('click', () => void downloadAnyway(entry))
				item.appendChild(label)
				item.appendChild(button)
				duplicateList.appendChild(item)
			}
			failures.hidden = retryItems.length === 0 && duplicateEntries.length === 0
		}
		const finishIfNothingToReview = () => {
			if (retryItems.length || duplicateEntries.length) return
			this.saveNetworkOptions()
			void handleClose()
		}
		const downloadAnyway = async (entry: DuplicateEntry) => {
			if (submitButton.disabled) return
			submitButton.disabled = addPausedButton.disabled = retryButton.disabled = true
			let results: void | TaskCreationResult[]
			try {
				results = await this.submitData([entry.item], entry.formObj, { overrideDuplicates: true })
			} catch (error) {
				results = [{ outcome: 'failed', error: String(error) }]
			} finally {
				submitButton.disabled = addPausedButton.disabled = retryButton.disabled = false
			}
			duplicateEntries = duplicateEntries.filter(other => other !== entry)
			const [result] = (results || []) as TaskCreationResult[]
			if (result?.outcome === 'duplicate') {
				duplicateEntries.push({ ...entry, reasons: describeDuplicateReasons(result.reasons) })
			} else if (result?.outcome === 'failed') {
				const item = document.createElement('li')
				item.textContent = formatEntryLabel(entry.formObj.url ?? entry.item.url, result.error)
				errorList.appendChild(item)
				retryItems.push(entry.item)
				retryOptions = entry.formObj
				retryAdmissionOptions = undefined
			}
			renderDuplicates()
			finishIfNothingToReview()
		}
		const submit = async (
			dataList: TaskFormItem[],
			formObj: Partial<TaskData>,
			admissionOptions?: TaskAdmissionOptions,
		) => {
			if (submitButton.disabled) return
			submitButton.disabled = addPausedButton.disabled = retryButton.disabled = true
			let results: void | TaskCreationResult[]
			try {
				results = await this.submitData(dataList, formObj, admissionOptions)
			} catch (error) {
				results = dataList.map(() => ({ outcome: 'failed', error: String(error) }))
			} finally {
				submitButton.disabled = addPausedButton.disabled = retryButton.disabled = false
			}

			errorList.textContent = ''
			retryItems = []
			for (const [index, result] of (results || []).entries()) {
				const data = dataList[index]
				if (result.outcome === 'duplicate') {
					duplicateEntries.push({ item: { ...data, inum: data.inum ?? index + 1 }, formObj, reasons: describeDuplicateReasons(result.reasons) })
					continue
				}
				if (result.outcome !== 'failed') continue
				const item = document.createElement('li')
				item.textContent = formatEntryLabel(formObj.url ?? data.url, result.error)
				errorList.appendChild(item)
				retryItems.push({ ...data, inum: data.inum ?? index + 1 })
			}

			if (retryItems.length) {
				retryOptions = formObj
				retryAdmissionOptions = admissionOptions
			}
			renderDuplicates()
			finishIfNothingToReview()
		}
		retryButton.addEventListener('click', () => {
			void submit(retryItems, retryOptions, retryAdmissionOptions)
		})

		this.addEventListener('submit', async event => {
			event.preventDefault()
			if (submitButton.disabled) return
			const dataList = this.getDataList()
			if (!dataList.length) return

			const formObj: Partial<MultithreadedTaskData> = {}
			for (const input of this.querySelectorAll(
				'[data-key]') as NodeListOf<HTMLInputElement>)
				if (!input.disabled)
					(formObj as any)[input.dataset.key!] = input.value

			let ft = (formObj.filenameTemplate || '').trim()
			if (!ft) ft = this.getDefaultFilenameTemplate()
			if (dataList.length > 1 && ft && !hasFilenameTemplateToken(ft) &&
				!(ft.endsWith('/') || ft.endsWith('\\')))
				ft += '/'
			formObj.filenameTemplate = ft

			if (this.addingPaused || this.submissionMode === 'paused')
				formObj.state = 'paused'

			const admissionOptions: TaskAdmissionOptions | undefined =
				this.getIgnoreHistory() ? { ignoreHistory: true } : undefined
			duplicateEntries = []
			await submit(dataList, formObj, admissionOptions)
		})

		this.querySelector('.cancel')!.addEventListener('click', () => { void handleClose() })

		this.querySelector('.copy-address')!.addEventListener('click', async () => {
			const dataList = this.getDataList()
			if (!dataList.length) return

			const crlf = (options.os ?? await getPlatformOS()) === 'win'
				? '\r\n' : '\n'
			await navigator.clipboard!.writeText(
				dataList.map(v => v.url).join(crlf) + (dataList.length > 1 ? crlf : ''))
		})

		const fileSize = this.querySelector('.file-size-span')!
		this.querySelector('[data-key="url"]')!.addEventListener('input', () => {
			fileSize.classList.add('obsolete')
		})

		const checksumInput = this.querySelector(
			'[data-key="checksum"]') as HTMLInputElement
		checksumInput.addEventListener('change', () => {
			checksumInput.value = checksumInput.value.replace(/\s/g, '')
		})

		this.initFilenameTemplateTools()
	}

	private initFilenameTemplateTools() {
		const filenameInput = this.querySelector('[data-key="filenameTemplate"]') as HTMLInputElement | null
		const presetSelect = this.querySelector('.filename-preset-select') as HTMLSelectElement | null
		const placeholderSelect = this.querySelector('.filename-placeholder-select') as HTMLSelectElement | null
		const suggestionSelect = this.querySelector('.filename-suggestion-select') as HTMLSelectElement | null
		if (!filenameInput || !presetSelect || !placeholderSelect) return

		const isLocked = () =>
			this.classList.contains('readonly') || filenameInput.readOnly || filenameInput.disabled

		const syncPresetSelect = () => {
			const matched = FILENAME_TEMPLATE_PRESETS.find(p => p.template === filenameInput.value)
			presetSelect.value = matched ? matched.id : ''
		}

		const syncSuggestionSelect = () => {
			if (!suggestionSelect) return
			const options = Array.from((suggestionSelect as unknown as { children?: HTMLOptionElement[] }).children || [])
			const matched = options.find(opt => opt.value && opt.value === filenameInput.value)
			suggestionSelect.value = matched ? matched.value : ''
		}

		this.syncFilenameControls = () => {
			syncPresetSelect()
			syncSuggestionSelect()
		}

		const dispatchInputPreservingMemory = () => {
			this.suppressPresetMemoryUpdate = true
			try {
				filenameInput.dispatchEvent(new Event('input', { bubbles: true }))
			} finally {
				this.suppressPresetMemoryUpdate = false
			}
		}

		presetSelect.addEventListener('change', () => {
			if (isLocked()) {
				syncPresetSelect()
				return
			}
			if (!presetSelect.value) {
				this.saveRememberedFilenamePreset(undefined)
				return
			}
			const preset = FILENAME_TEMPLATE_PRESETS.find(p => p.id === presetSelect.value)
			if (!preset) return
			filenameInput.value = preset.template
			this.saveRememberedFilenamePreset(preset.id)
			dispatchInputPreservingMemory()
		})

		filenameInput.addEventListener('input', () => {
			syncPresetSelect()
			syncSuggestionSelect()
			if (!this.suppressPresetMemoryUpdate && this.presetMemoryKey && !presetSelect.value) {
				this.saveRememberedFilenamePreset(undefined)
			}
		})

		placeholderSelect.addEventListener('change', () => {
			const token = placeholderSelect.value
			placeholderSelect.value = ''
			if (!token || isLocked()) return
			const start = filenameInput.selectionStart ?? filenameInput.value.length
			const end = filenameInput.selectionEnd ?? filenameInput.value.length
			filenameInput.value =
				filenameInput.value.slice(0, start) + token + filenameInput.value.slice(end)
			const cursor = start + token.length
			filenameInput.setSelectionRange?.(cursor, cursor)
			filenameInput.focus?.()
			syncPresetSelect()
			syncSuggestionSelect()
			filenameInput.dispatchEvent(new Event('input', { bubbles: true }))
		})

		if (suggestionSelect && !this.suggestionSelectInitialized) {
			this.suggestionSelectInitialized = true
			suggestionSelect.addEventListener('change', () => {
				if (isLocked()) {
					syncSuggestionSelect()
					return
				}
				const selectedTemplate = suggestionSelect.value
				if (!selectedTemplate) return
				filenameInput.value = selectedTemplate
				const matchedPreset = FILENAME_TEMPLATE_PRESETS.find(p => p.template === selectedTemplate)
				this.saveRememberedFilenamePreset(matchedPreset?.id)
				dispatchInputPreservingMemory()
			})
		}
	}

	enableFilenamePresetMemory(key = `filenamePreset.${location.pathname}`) {
		this.presetMemoryKey = key
	}

	getRememberedFilenamePreset(): FilenameTemplatePreset['id'] | undefined {
		if (!this.presetMemoryKey) return undefined
		try {
			const stored = localStorage.getItem(this.presetMemoryKey)
			if (!stored) return undefined
			return FILENAME_TEMPLATE_PRESETS.find(p => p.id === stored)?.id
		} catch {
			return undefined
		}
	}

	private saveRememberedFilenamePreset(presetId?: FilenameTemplatePreset['id']) {
		if (!this.presetMemoryKey) return
		try {
			if (presetId) localStorage.setItem(this.presetMemoryKey, presetId)
			else localStorage.removeItem(this.presetMemoryKey)
		} catch { }
	}

	setFilenameTemplate(template: string) {
		const input = this.querySelector<HTMLInputElement>('[data-key="filenameTemplate"]')
		if (!input) return
		input.value = template
		this.syncFilenameControls?.()
	}

	setFilenameSuggestions(
		candidates: FilenameSuggestionCandidate[],
		options: { defaultToTop?: boolean } = {},
	) {
		const filenameInput = this.querySelector('[data-key="filenameTemplate"]') as HTMLInputElement | null
		const suggestionSelect = this.querySelector('.filename-suggestion-select') as HTMLSelectElement | null
		const label = this.querySelector('.filename-suggestions-label') as HTMLElement | null
		if (!filenameInput || !suggestionSelect) return

		suggestionSelect.textContent = ''
		if (!candidates.length) {
			if (label) label.hidden = true
			this.syncFilenameControls?.()
			return
		}
		if (label) {
			label.hidden = false
			label.removeAttribute('hidden')
		}

		const customOpt = document.createElement('option')
		customOpt.value = ''
		customOpt.textContent = M.filenameSuggestionCustom || 'Custom / manual'
		suggestionSelect.appendChild(customOpt)

		for (const candidate of candidates) {
			const opt = document.createElement('option')
			opt.value = candidate.template
			opt.textContent = candidate.resolved
			if (candidate.presetId) opt.dataset.presetId = candidate.presetId
			suggestionSelect.appendChild(opt)
		}

		if (options.defaultToTop) {
			this.setFilenameTemplate(candidates[0].template)
		} else {
			this.syncFilenameControls?.()
		}
	}

	private updateAddPausedButtonVisibility() {
		if (!this.addPausedButton) return
		this.addPausedButton.hidden =
			this.submissionMode === 'paused' || !this.showAddPausedSetting
	}

	setSubmissionMode(mode: TaskFormSubmissionMode) {
		this.submissionMode = mode === 'paused' ? 'paused' : 'download'
		this.classList.toggle('submit-paused', this.submissionMode === 'paused')
		this.updateAddPausedButtonVisibility()
	}

	getSubmissionMode(): TaskFormSubmissionMode {
		return this.submissionMode
	}

	setIgnoreHistory(value: boolean) {
		const checkbox = this.querySelector<HTMLInputElement>('[data-ignore-history]')
		if (checkbox) checkbox.checked = Boolean(value)
	}

	getIgnoreHistory(): boolean {
		if (this.classList.contains('editing')) return false
		const checkbox = this.querySelector<HTMLInputElement>('[data-ignore-history]')
		return Boolean(checkbox && !checkbox.disabled && checkbox.checked)
	}

	private willSaveNetworkOptions = false // only if loaded from default

	async loadDefaultNetworkOptions(preloaded?: PreloadedNetworkOptions) {
		const obj = preloaded ?? await remoteSettings.load([
			...NETWORK_OPTIONS_KEYS, 'rememberLastNetworkOptions',
		])
		for (const input of this.querySelectorAll(
			'.network-options [data-key]') as NodeListOf<HTMLInputElement>) {
			const key = input.dataset.key!
			input.value = obj[key as keyof NetworkOptions] + ''
		}
		if (obj.rememberLastNetworkOptions)
			this.willSaveNetworkOptions = true
	}

	private saveNetworkOptions() {
		if (!this.willSaveNetworkOptions) return
		const obj: Partial<Settings> = {}
		for (const input of this.querySelectorAll(
			'.network-options [data-key]') as NodeListOf<HTMLInputElement>) {
			const key = input.dataset.key!
			Object.assign(obj, { [key]: input.value ? Number(input.value) : '' })
		}
		void remoteSettings.set(obj)
	}

	loadFromTaskData(data: TaskData) {
		for (const input of this.querySelectorAll(
			'[data-key]') as NodeListOf<HTMLInputElement>) {
			const key = input.dataset.key! as keyof TaskData
			if (data[key] === undefined) continue
			input.value = data[key] + ''
		}
		this.syncFilenameControls?.()
	}

	resetForTaskLoad() {
		this.classList.remove('editing', 'readonly', 'no-range', 'monitor', 'submit-paused')
		this.addingPaused = 0
		this.submissionMode = 'download'
		this.willSaveNetworkOptions = false
		for (const input of this.querySelectorAll(
			'[data-key]') as NodeListOf<HTMLInputElement>) {
			input.value = ''
			input.readOnly = false
			input.disabled = false
		}
		const ignoreHistoryCheckbox = this.querySelector<HTMLInputElement>('[data-ignore-history]')
		if (ignoreHistoryCheckbox) {
			ignoreHistoryCheckbox.checked = false
			ignoreHistoryCheckbox.disabled = false
		}
		for (const select of this.querySelectorAll(
			'.filename-template-tools select, .filename-suggestion-select') as NodeListOf<HTMLSelectElement>) {
			select.disabled = false
		}
		this.querySelector('.file-size-span')?.classList.remove('obsolete')
		for (const sel of [
			'.save-recovery',
			'.file-size-label',
			'.destination-label',
			'.original-filename-label',
			'.filename-suggestions-label',
			'.submission-failures',
		]) {
			const el = this.querySelector<HTMLElement>(sel)
			if (el) el.hidden = true
		}
		const errList = this.querySelector('.submission-errors')
		if (errList) errList.textContent = ''
		this.setFilenameSuggestions([])
		this.submitData = () => { }
		this.getDataList = () => [{}]
	}

	getDataList = (): TaskFormItem[] => [{}]

	getDefaultFilenameTemplate = () => '' // *text* for convert-url-provider

	submitData: (
		dataList: TaskFormItem[],
		formObj: Partial<TaskData>,
		options?: TaskAdmissionOptions,
	) => void | Promise<TaskCreationResult[]> = async (dataList, formObj, options) => {
		const creationDate = new Date()
		const tasks = dataList.map(({ removeSourceDownloadId, ...data }, index) => ({
			type: 'MultithreadedTask' as const,
			state: 'downloading',
			creationDate,
			inum: index + 1,
			...data, ...formObj,
		} as MultithreadedTaskData))
		const sourceDownloadIds = dataList.map(item => item.removeSourceDownloadId ?? null)
		const hasSourceIds = sourceDownloadIds.some(id => id !== null)
		const admissionOptions = admissionOptionsFor(options)
		const results = admissionOptions
			? await backgroundRemote.createTasks(
				tasks,
				hasSourceIds ? sourceDownloadIds : undefined,
				admissionOptions,
			)
			: hasSourceIds
				? await backgroundRemote.createTasks(tasks, sourceDownloadIds)
				: await backgroundRemote.createTasks(tasks)
		if (results?.length !== tasks.length) throw new Error(M.e_unknownError)
		return results
	}
}
customElements.define('task-form', TaskFormElement, { extends: 'form' })
