import { applyI18n, applyI18nAttr, M } from "../util/webext/i18n.js";
import "../common/elements/x-tab.js"
import "./url-provider.js";
import { URLProviderElement, ListURLProviderElement } from "./url-provider.js";
import "./task-form.js";
import { TaskFormElement, TaskFormSubmissionMode } from "./task-form.js";
import { escToCloseWindow } from "../common/common.js";
import { TaskData } from "../common/task-data.js";
import { XActivatableElement } from "../common/elements/x-tab.js";

export interface CreateDialogParams {
	selectedLinks: boolean
	convert: boolean
	submissionMode: TaskFormSubmissionMode
	sourceTabRequested: boolean
	sourceTabId?: number
}

/**
 * Parse and validate `/dialog/create.html` invocation query parameters.
 *
 * Supported parameters and defaults:
 * - `selectedLinks`: `'1'` (non-zero number) activates the link picker with preselected anchors (default `false`).
 * - `convert`: `'1'` (non-zero number) activates the convert-from-browser-downloads tab (default `false`).
 * - `mode`: `'paused' | 'download'` submission mode allowlist; `'paused'` sets primary submission to create
 *   paused tasks, while missing or invalid values default to `'download'`.
 * - `sourceTabId`: non-negative safe integer ID of the invoking browser tab; when present, pins referrer
 *   and link discovery to that tab rather than substituting another tab (default `undefined`).
 */
export function parseCreateDialogParams(href: string): CreateDialogParams {
	const { searchParams } = new URL(href)
	const rawMode = searchParams.get('mode')
	const submissionMode: TaskFormSubmissionMode = rawMode === 'paused' ? 'paused' : 'download'
	const sourceTabRequested = searchParams.has('sourceTabId')
	let sourceTabId: number | undefined
	if (sourceTabRequested) {
		const rawTabId = searchParams.get('sourceTabId') || ''
		if (/^\d+$/.test(rawTabId)) {
			const parsed = Number(rawTabId)
			if (Number.isSafeInteger(parsed)) sourceTabId = parsed
		}
	}
	return {
		selectedLinks: Boolean(Number(searchParams.get('selectedLinks'))),
		convert: Boolean(Number(searchParams.get('convert'))),
		submissionMode,
		sourceTabRequested,
		sourceTabId,
	}
}

function appendUnavailableSourceOption(referrerSelect: HTMLSelectElement, value: string) {
	const option = document.createElement('option')
	option.textContent = M.pageHasBeenClosed
	option.value = value
	option.dataset['url'] = ''
	referrerSelect.appendChild(option)
	referrerSelect.value = value
}

export async function initCreateDialog(href = location.href) {
	applyI18n()
	applyI18nAttr('placeholder')
	applyI18nAttr('title')
	escToCloseWindow()

	const params = parseCreateDialogParams(href)

	const referrerSelect = document.getElementById('referrer-select') as HTMLSelectElement
	let referrerSentry = {}
	const providerSentryMap = new Map<URLProviderElement, {}>()

	function checkProviderUpdate(provider: URLProviderElement) {
		if (providerSentryMap.get(provider) === referrerSentry) return
		provider.update(Number(referrerSelect.value))
		providerSentryMap.set(provider, referrerSentry)
	}

	const taskForm = document.querySelector('.task-form') as TaskFormElement
	taskForm.init()
	for (const key of ['referrer', 'url']) {
		const input = taskForm.querySelector(
			`[data-key="${CSS.escape(key)}"]`) as HTMLInputElement
		input.disabled = true
		input.closest('label')!.hidden = true
	}
	taskForm.setSubmissionMode(params.submissionMode)
	void taskForm.loadDefaultNetworkOptions()

	const sourceBatches = new WeakMap<Partial<TaskData>[], {
		provider: URLProviderElement
		items: Partial<TaskData>[]
	}>()
	taskForm.getDataList = () => {
		const referrer = referrerSelect.selectedOptions[0]?.dataset['url']
		const provider = activeURLProvider()
		const items = provider.get()
		const batch = items.map(item => ({ referrer, ...item }))
		sourceBatches.set(batch, { provider, items })
		return batch
	}
	taskForm.getDefaultFilenameTemplate =
		() => activeURLProvider().defaultFilenameTemplate || ''
	taskForm.doAfterSubmitting = (batch, results) => {
		const source = batch && sourceBatches.get(batch)
		if (source) source.provider.doAfterSubmitting(source.items, results)
	}

	for (const provider of document.querySelectorAll('#url-providers x-page > *'))
		(provider as URLProviderElement).init()

	function activeURLProvider() {
		return document.querySelector(
			'#url-providers x-page[active] > .url-provider') as URLProviderElement
	}

	if (params.selectedLinks) {
		const linkURLProvider = document.querySelector(
			'link-url-provider') as ListURLProviderElement
		linkURLProvider.usePreselectedData = true
		const page = linkURLProvider.closest('x-page') as XActivatableElement
		page.active = true
	}
	if (params.convert) {
		const page = document.querySelector('convert-url-provider')!
			.closest('x-page') as XActivatableElement
		page.active = true
	}

	async function reloadReferrers() {
		referrerSelect.textContent = ''
		const tabs = await browser.tabs.query({ windowType: 'normal' })
		const appendTabOption = (tab: browser.tabs.Tab) => {
			const option = document.createElement('option')
			option.textContent = (tab.title ? (tab.title + ' | ') : '') + tab.url
			option.value = '' + tab.id
			option.dataset['url'] = tab.url
			referrerSelect.appendChild(option)
		}
		for (const tab of tabs) appendTabOption(tab)

		if (params.sourceTabRequested) {
			if (params.sourceTabId !== undefined) {
				if (tabs.some(t => t.id === params.sourceTabId)) {
					referrerSelect.value = '' + params.sourceTabId
				} else {
					try {
						const tab = await browser.tabs.get(params.sourceTabId)
						if (tab && tab.id === params.sourceTabId) {
							appendTabOption(tab)
							referrerSelect.value = '' + params.sourceTabId
						} else {
							appendUnavailableSourceOption(referrerSelect, '' + params.sourceTabId)
						}
					} catch {
						appendUnavailableSourceOption(referrerSelect, '' + params.sourceTabId)
					}
				}
			} else {
				appendUnavailableSourceOption(referrerSelect, '-1')
			}
		} else {
			if (!tabs.length) return
			referrerSelect.value = '' + tabs.reduce(
				(p, v) => p.lastAccessed! > v.lastAccessed! ? p : v).id
		}

		function forceUpdate() {
			referrerSentry = {}
			checkProviderUpdate(activeURLProvider())
		}
		referrerSelect.addEventListener('change', forceUpdate)

		document.querySelector('#url-providers')!.addEventListener('activate',
			() => { checkProviderUpdate(activeURLProvider()) })
		forceUpdate()
	}

	await reloadReferrers()
}

if (typeof document !== 'undefined' &&
	typeof document.getElementById === 'function' &&
	typeof document.querySelector === 'function' &&
	document.getElementById('referrer-select') &&
	document.querySelector('.task-form')) {
	void initCreateDialog()
}
