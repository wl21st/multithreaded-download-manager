import "../common/elements/x-tab.js"
import { applyI18n, applyI18nAttr, M } from "../util/webext/i18n.js";
import { loadAndRenderChangelog } from "./about-changelog.js";
import {
	backgroundRemote, getBuiltinActionContentType, removeBrowserDownload, isValidProtocolURL
} from "../common/common.js";
import { registerRemoteHandler } from "../util/webext/remote.js";
import { remoteSettings, Settings, DestinationMode } from "../common/settings.js";
import { importTemplate } from "../util/dom.js";
import {
	DestinationFormConfig,
	evaluateDestinationUIState,
	pickAndValidateDestinationFolder,
} from "./destination-options.js";
import { QueueLimitOptionsController } from "./queue-limit-options.js";
import { QueueLimitValidationReason } from "../common/queue-limits.js";
import { bindFilenameTemplateOptions } from "./filename-template-options.js";
import { FilenameOS } from "../common/filename-sanitize.js";

applyI18n()
applyI18nAttr('label')
applyI18nAttr('placeholder')

const iconColorDetails = document.getElementById('icon-color-details')!
const destinationModeSelect = document.querySelector('select[data-key="destinationMode"]') as HTMLSelectElement
const destinationPathInput = document.getElementById('destination-path-input') as HTMLInputElement
const destinationSubfolderInput = document.getElementById('destination-subfolder-input') as HTMLInputElement
const explicitDestinationRow = document.getElementById('explicit-destination-row')!
const resolvedDownloadsRow = document.getElementById('resolved-downloads-row')!
const resolvedDownloadsPath = document.getElementById('resolved-downloads-path')!
const destinationEffectivePath = document.getElementById('destination-effective-path')!
const destinationValidationStatus = document.getElementById('destination-validation-status')!
const helperStatusText = document.getElementById('helper-status-text')!
const helperTestRefreshBtn = document.getElementById('helper-test-refresh') as HTMLButtonElement
const chooseDestinationFolderBtn = document.getElementById('choose-destination-folder') as HTMLButtonElement
const simultaneousTasksInput = document.getElementById('simultaneous-tasks-input') as HTMLInputElement
const simultaneousTasksError = document.getElementById('simultaneous-tasks-error')!
const hostLimitHostInput = document.getElementById('host-limit-host-input') as HTMLInputElement
const hostLimitValueInput = document.getElementById('host-limit-value-input') as HTMLInputElement
const hostLimitAddBtn = document.getElementById('host-limit-add') as HTMLButtonElement
const hostLimitsError = document.getElementById('host-limits-error')!
const hostLimitsEmpty = document.getElementById('host-limits-empty')!
const hostLimitsList = document.getElementById('host-limits-list')!
const filenamePresetSelect = document.getElementById('filename-template-preset') as HTMLSelectElement
const filenamePatternInput = document.getElementById('filename-template-pattern') as HTMLInputElement
const filenameMissingTitleSelect = document.getElementById('filename-missing-title-mode') as HTMLSelectElement
const filenamePreviewEl = document.getElementById('filename-template-preview')!
let optionsPlatformOS: FilenameOS = 'win'
const filenameTemplateUI = bindFilenameTemplateOptions(
	{
		presetSelect: filenamePresetSelect,
		patternInput: filenamePatternInput,
		missingTitleSelect: filenameMissingTitleSelect,
		previewEl: filenamePreviewEl,
	},
	value => remoteSettings.set({ filenameTemplate: value }),
	() => optionsPlatformOS,
)
void browser.runtime.getPlatformInfo().then(({ os }) => {
	optionsPlatformOS = os
	document.getElementById('option-click-download')!.hidden = os !== 'mac'
	filenameTemplateUI.refresh()
})

function readDestinationConfig(): DestinationFormConfig {
	return {
		destinationMode: (destinationModeSelect.value || 'systemDownloads') as DestinationMode,
		destinationPath: destinationPathInput.value || '',
		destinationSubfolder: destinationSubfolderInput.value || '',
	}
}

function updateDestinationModeVisibility(mode: string) {
	const isExplicit = mode === 'explicitFolder'
	explicitDestinationRow.hidden = !isExplicit
	resolvedDownloadsRow.hidden = isExplicit
}

let destinationRefreshSeq = 0
async function refreshDestinationStatus() {
	const seq = ++destinationRefreshSeq
	const cfg = readDestinationConfig()
	updateDestinationModeVisibility(cfg.destinationMode)
	destinationValidationStatus.textContent = M.destinationValidating
	destinationValidationStatus.className = 'destination-status'

	const state = await evaluateDestinationUIState(cfg, backgroundRemote)
	if (seq !== destinationRefreshSeq) return

	if (state.helperAvailable) {
		helperStatusText.textContent = M('helperStatusAvailable', state.helperProtocolVersion ?? 1, state.helperPid ?? '')
		helperStatusText.className = 'status-ok'
	} else {
		helperStatusText.textContent = M.helperStatusUnavailable
		helperStatusText.className = 'status-error'
	}

	resolvedDownloadsPath.textContent = state.systemDownloadsPath || state.systemDownloadsError || '-'
	destinationEffectivePath.textContent = state.effectivePath || '-'

	if (state.valid) {
		destinationValidationStatus.textContent = M.destinationValidWritable
		destinationValidationStatus.className = 'destination-status status-ok'
	} else {
		destinationValidationStatus.textContent = state.errorMessage || M.helperStatusUnavailable
		destinationValidationStatus.className = 'destination-status status-error'
	}
}

type InputElements = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
type InputCallback = (input: InputElements) => unknown
const inputCallbacks = new Map<keyof Settings, InputCallback>([
	['iconColor', input => {
		iconColorDetails.classList.toggle('visible', input.value === 'custom')
	}],
	['destinationMode', input => {
		updateDestinationModeVisibility(input.value)
		void refreshDestinationStatus()
	}],
	['destinationPath', () => void refreshDestinationStatus()],
	['destinationSubfolder', () => void refreshDestinationStatus()],
	['filenameTemplate', () => filenameTemplateUI.refresh()],
	['filenameMissingTitleMode', () => filenameTemplateUI.refresh()],
])

helperTestRefreshBtn.addEventListener('click', () => {
	void refreshDestinationStatus()
})

chooseDestinationFolderBtn.addEventListener('click', async () => {
	const res = await pickAndValidateDestinationFolder(
		destinationPathInput.value,
		destinationSubfolderInput.value,
		backgroundRemote,
	)
	if (res.cancelled) return
	if (!res.picked) {
		destinationValidationStatus.textContent = res.errorMessage || M.helperStatusUnavailable
		destinationValidationStatus.className = 'destination-status status-error'
		return
	}
	if (!res.valid) {
		destinationValidationStatus.textContent = res.errorMessage || M.helperStatusUnavailable
		destinationValidationStatus.className = 'destination-status status-error'
		return
	}
	destinationModeSelect.value = 'explicitFolder'
	destinationPathInput.value = res.selectedPath
	await remoteSettings.set({
		destinationMode: 'explicitFolder',
		destinationPath: res.selectedPath,
	})
	await refreshDestinationStatus()
})

function formatQueueLimitError(reason: QueueLimitValidationReason, host?: string) {
	if (reason === 'invalid-hostname') return M.queueLimitInvalidHostname
	if (reason === 'duplicate-hostname') return M('queueLimitDuplicateHostname', host || '')
	if (reason === 'save-failed') return M.queueLimitSaveFailed
	return M.queueLimitInvalidNumber
}

function clearQueueLimitError(target: HTMLElement, ...inputs: HTMLInputElement[]) {
	target.hidden = true
	target.textContent = ''
	for (const input of inputs) input.removeAttribute('aria-invalid')
}

function showQueueLimitError(target: HTMLElement, message: string, ...inputs: HTMLInputElement[]) {
	target.textContent = message
	target.hidden = false
	for (const input of inputs) input.setAttribute('aria-invalid', 'true')
}

const queueLimitController = new QueueLimitOptionsController({
	async load() {
		const data = await remoteSettings.load(['simultaneousTasks', 'hostDownloadLimits'])
		return {
			simultaneousTasks: data.simultaneousTasks,
			hostDownloadLimits: data.hostDownloadLimits,
		}
	},
	async save(patch) {
		await remoteSettings.set(patch)
	},
})

function renderHostLimitRules() {
	const { hostRules } = queueLimitController.getState()
	hostLimitsList.innerHTML = ''
	hostLimitsEmpty.hidden = hostRules.length > 0
	for (const rule of hostRules) {
		const rowFrag = importTemplate('host-limit-item-template')
		const row = rowFrag.querySelector('.host-limit-row') as HTMLElement
		const hostInput = row.querySelector('.host-limit-row-host') as HTMLInputElement
		const limitInput = row.querySelector('.host-limit-row-limit') as HTMLInputElement
		const removeBtn = row.querySelector('.host-limit-row-remove') as HTMLButtonElement
		hostInput.value = rule.host
		limitInput.value = String(rule.limit)
		removeBtn.textContent = M.remove

		const saveEdit = async () => {
			clearQueueLimitError(hostLimitsError, hostInput, limitInput)
			const res = await queueLimitController.editHostRule(rule.host, hostInput.value, limitInput.value)
			if (!row.isConnected) return
			if (!res.ok) {
				if (res.reason === 'save-failed') {
					renderHostLimitRules()
					showQueueLimitError(hostLimitsError, formatQueueLimitError(res.reason))
					return
				}
				const badInput = res.field === 'limit' ? limitInput : hostInput
				showQueueLimitError(hostLimitsError, formatQueueLimitError(res.reason, res.host), badInput)
				return
			}
			renderHostLimitRules()
		}
		hostInput.addEventListener('change', () => { void saveEdit() })
		limitInput.addEventListener('change', () => { void saveEdit() })
		removeBtn.addEventListener('click', async () => {
			clearQueueLimitError(hostLimitsError, hostLimitHostInput, hostLimitValueInput)
			removeBtn.disabled = true
			try {
				const result = await queueLimitController.removeHostRule(rule.host)
				if (result.ok) renderHostLimitRules()
				else if (result.reason === 'save-failed') showQueueLimitError(hostLimitsError, formatQueueLimitError(result.reason))
			} finally {
				removeBtn.disabled = false
			}
		})
		hostLimitsList.append(rowFrag)
	}
}

void queueLimitController.load().then(state => {
	simultaneousTasksInput.value = String(state.globalLimit)
	renderHostLimitRules()
})

simultaneousTasksInput.addEventListener('change', async () => {
	clearQueueLimitError(simultaneousTasksError, simultaneousTasksInput)
	const res = await queueLimitController.updateGlobalLimit(simultaneousTasksInput.value)
	if (!res.ok) {
		if (res.reason === 'save-failed') {
			simultaneousTasksInput.value = String(queueLimitController.getState().globalLimit)
			showQueueLimitError(simultaneousTasksError, formatQueueLimitError(res.reason))
			return
		}
		showQueueLimitError(simultaneousTasksError, formatQueueLimitError(res.reason), simultaneousTasksInput)
		return
	}
	simultaneousTasksInput.value = String(res.globalLimit)
})

async function handleAddHostLimit() {
	clearQueueLimitError(hostLimitsError, hostLimitHostInput, hostLimitValueInput)
	const res = await queueLimitController.addHostRule(hostLimitHostInput.value, hostLimitValueInput.value)
	if (!res.ok) {
		if (res.reason === 'save-failed') {
			showQueueLimitError(hostLimitsError, formatQueueLimitError(res.reason))
			return
		}
		const badInput = res.field === 'limit' ? hostLimitValueInput : hostLimitHostInput
		showQueueLimitError(hostLimitsError, formatQueueLimitError(res.reason, res.host), badInput)
		return
	}
	hostLimitHostInput.value = ''
	hostLimitValueInput.value = ''
	renderHostLimitRules()
}

hostLimitAddBtn.addEventListener('click', () => { void handleAddHostLimit() })
for (const input of [hostLimitHostInput, hostLimitValueInput]) {
	input.addEventListener('keydown', event => {
		if (event.key === 'Enter') {
			event.preventDefault()
			void handleAddHostLimit()
		}
	})
}

for (const input of document.querySelectorAll(
	'[data-key]') as NodeListOf<InputElements>) {
	const key = input.dataset.key!
	remoteSettings.get(key as any).then(value => {
		if (input.type === 'checkbox')
			(input as HTMLInputElement).checked = value
		else
			input.value = '' + value
		void (inputCallbacks.get(key as keyof Settings) || (_ => 0))(input)
	})
	input.addEventListener('change', () => {
		if (!input.checkValidity()) return
		let value: any
		if (input.type === 'number') {
			value = (!input.required && !input.value) ? '' : Number(input.value)
		} else if (input.type === 'checkbox')
			value = (input as HTMLInputElement).checked
		else value = input.value
		void remoteSettings.set({ [key]: value })
		void (inputCallbacks.get(key as keyof Settings) || (_ => 0))(input)
	})
}

async function getCurrentDedicatedTab() {
	const tab = await browser.tabs.getCurrent()
	if (tab && tab.url &&
		tab.url.toLowerCase().startsWith(location.origin.toLowerCase()))
		return tab
	return undefined
}

export class OptionsRemote {
	async activateDedicated() {
		const tab = await getCurrentDedicatedTab()
		if (!tab) return false
		void browser.tabs.update(tab.id!, { active: true })
		void browser.windows.update(tab.windowId!, { focused: true })
		return true
	}
}
const optionsRemoteRegister = registerRemoteHandler(new OptionsRemote)

remoteSettings.get('showOptionsInDedicatedTab').then(async value => {
	if (!value || await getCurrentDedicatedTab()) return
	optionsRemoteRegister.destroy()
	void backgroundRemote.openOptions()
	location.href = 'about:blank'
})

backgroundRemote.getFallbackEncoding().then(value => {
	(document.querySelector('input[data-key="legacyFilenameEncoding"]') as
		HTMLInputElement).placeholder = value
})

document.querySelector('#play-all-completed-sound')!.addEventListener('click', () => {
	void backgroundRemote.playAllCompletedSound()
})

const configureMonitorURLs = new Set()
for (const type of ['open', 'save'] as const) {
	const anchor = document.getElementById(
		`configure-monitor-builtin-${type}`) as HTMLAnchorElement
	anchor.href = URL.createObjectURL(new File(
		['You can now close or remove this file.'],
		`Configure.MDM-${type.toUpperCase()}`,
		{ type: getBuiltinActionContentType(type) }))
	configureMonitorURLs.add(anchor.href)
}
browser.downloads.onChanged.addListener(async ({ id, state }) => {
	if (state && state.current === 'complete') {
		const download = await browser.downloads.search({ id })
		if (download.length && configureMonitorURLs.has(download[0].url)) {
			try { await browser.downloads.removeFile(id) } catch { }
			void removeBrowserDownload(id)
		}
	}
})

const autoImportContainer = document.getElementById('auto-import-container')!

class AutoImportExtItemElement extends HTMLElement {
	static readonly tagName = 'auto-import-ext-item'
	static readonly parent = document.getElementById('auto-import-ext-list')!

	static get(id: string) {
		return this.parent.querySelector(
			`${this.tagName}[data-id="${CSS.escape(id)}"]`
		) as AutoImportExtItemElement | null
	}

	private checkbox!: HTMLInputElement

	init(id: string, checked: boolean) {
		this.append(importTemplate('auto-import-ext-item-template'))
		this.dataset.id = id
		this.checkbox = this.querySelector('input')!
		this.checkbox.checked = checked
		this.checkbox.addEventListener('change', () => {
			const autoImportExtList = ([...AutoImportExtItemElement
				.parent.getElementsByTagName(this.tagName)] as this[])
				.filter(v => v.checkbox.checked)
				.map(v => ({ id: v.dataset.id!, name: v.name }))
			void remoteSettings.set({ autoImportExtList })
		})
	}

	private _name = ''
	get name() { return this._name }
	set name(value: string) {
		this.querySelector('span')!.textContent = this._name = value
	}
}
customElements.define(AutoImportExtItemElement.tagName, AutoImportExtItemElement)

function addAutoImportExtItem(id: string, name: string, initChecked: boolean) {
	let item = AutoImportExtItemElement.get(id)
	if (item) { item.name = name; return }
	item = new AutoImportExtItemElement()
	item.init(id, initChecked)
	item.name = name
	AutoImportExtItemElement.parent.append(item)
}

function tryAddAutoImportExtItem(download: browser.downloads.DownloadItem) {
	if (!isValidProtocolURL(download.url)) return
	const id = download.byExtensionId
	if (!id || id === browser.runtime.id) return
	addAutoImportExtItem(id, download.byExtensionName || '', false)
}

document.getElementById('open-auto-import')!.addEventListener('click', async () => {
	AutoImportExtItemElement.parent.innerHTML = ''
	for (const v of await remoteSettings.get('autoImportExtList'))
		addAutoImportExtItem(v.id, v.name, true)
	for (const download of await browser.downloads.search({}))
		tryAddAutoImportExtItem(download)
	autoImportContainer.hidden = false
})

for (const modalContainer of document.querySelectorAll(
	'.modal-container') as NodeListOf<HTMLElement>) {
	modalContainer.addEventListener('click', event => {
		if (event.target !== modalContainer) return
		modalContainer.hidden = true
	})
	const modalClose = modalContainer.querySelector('.modal-close')
	if (modalClose) modalClose.addEventListener('click', () => {
		modalContainer.hidden = true
	})
}

browser.downloads.onCreated.addListener(download => {
	if (!autoImportContainer.hidden) tryAddAutoImportExtItem(download)
})

const filenameSearchContainer = document.getElementById('filename-search-container')!
document.getElementById('open-filename-search')!.addEventListener('click', () => {
	filenameSearchContainer.hidden = false
})

const aboutVersion = document.getElementById('about-version')
if (aboutVersion) {
	aboutVersion.textContent = browser.runtime.getManifest().version
}
const aboutChangelog = document.getElementById('about-changelog')
if (aboutChangelog) {
	void loadAndRenderChangelog(
		aboutChangelog,
		browser.runtime.getURL('changelog.json'),
		M.changelogUnavailable
	)
}
