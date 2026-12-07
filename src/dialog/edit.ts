import { escapeFilenameControls } from "../background/filename.js";
import { applyI18n, applyI18nAttr } from "../util/webext/i18n.js";
import "./task-form.js";
import { TaskFormElement } from "./task-form.js";
import { backgroundRemote, closeWindow, escToCloseWindow, formatSize } from "../common/common.js";
import { TaskData } from "../common/task-data.js";
import { remoteSettings } from "../common/settings.js";

applyI18n()
applyI18nAttr('placeholder')
applyI18nAttr('title')
escToCloseWindow()

const taskForm = document.querySelector('.task-form') as TaskFormElement
taskForm.init()

function showFileSize(size: number) {
	taskForm.querySelector('.file-size-value')!.textContent = formatSize(size)
	taskForm.querySelector('.file-size-label')!.removeAttribute('hidden')
}

const { searchParams } = new URL(location.href)
const taskId = searchParams.get('id') ? Number(searchParams.get('id')) : undefined

if (taskId !== undefined) {
	taskForm.classList.add('editing')
	taskForm.submitData = () => { }

	backgroundRemote.getTaskData(taskId).then(data => {
		if (!data) { closeWindow(); return }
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
		} else {
			for (const input of taskForm.querySelectorAll('[data-key]'))
				(input as HTMLInputElement).readOnly = true
			for (const select of taskForm.querySelectorAll('.filename-template-tools select'))
				(select as HTMLSelectElement).disabled = true
			taskForm.classList.add('readonly')
		}
	})
} else {
	void taskForm.loadDefaultNetworkOptions()
}

for (const key of ['url', 'referrer', 'filenameTemplate'] as const) {
	if (!searchParams.has(key)) continue
	const input = taskForm.querySelector(
		`[data-key="${CSS.escape(key)}"]`) as HTMLInputElement
	input.value = searchParams.get(key)!
	if (key === 'referrer' && !input.checkValidity()) input.value = ''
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

const tabTitle = (searchParams.get('tabTitle') || '').trim() || undefined
if (taskId === undefined && tabTitle) {
	const baseGetDataList = taskForm.getDataList
	taskForm.getDataList = () => baseGetDataList().map(item => ({ tabTitle, ...item }))
}
