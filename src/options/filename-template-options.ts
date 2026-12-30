import {
	FILENAME_TEMPLATE_PRESETS,
	matchFilenameTemplatePreset,
	resolveFilenameTemplateString,
} from "../common/filename-template.js";
import { FilenameOS, sanitizeFilenamePath } from "../common/filename-sanitize.js";
import { DEFAULT_FILENAME_TEMPLATE, FilenameMissingTitleMode } from "../common/settings.js";
import { TaskData } from "../common/task-data.js";

export interface FilenameTemplatePreviewResult {
	withTitle: string
	withoutTitle: string
}

const SAMPLE_PREVIEW_DATE = new Date(2026, 11, 4, 9, 5, 3)

export function renderFilenameTemplatePreview(
	pattern: string,
	missingTitleMode: FilenameMissingTitleMode,
	os: FilenameOS = 'win',
): FilenameTemplatePreviewResult {
	const effectivePattern = pattern.trim() || DEFAULT_FILENAME_TEMPLATE
	const baseTask: TaskData = {
		...TaskData.default(),
		url: 'https://example.com/downloads/archive.zip',
		referrer: 'https://example.com/docs',
		creationDate: SAMPLE_PREVIEW_DATE,
		inum: 1,
		text: 'archive-link',
		filenameTemplate: effectivePattern,
	}
	const withTitleRaw = resolveFilenameTemplateString(
		{ ...baseTask, tabTitle: 'Example Page' },
		{ defaultTemplate: DEFAULT_FILENAME_TEMPLATE, missingTitleMode },
	)
	const withoutTitleRaw = resolveFilenameTemplateString(
		{ ...baseTask, tabTitle: undefined },
		{ defaultTemplate: DEFAULT_FILENAME_TEMPLATE, missingTitleMode },
	)
	return {
		withTitle: sanitizeFilenamePath(withTitleRaw, os),
		withoutTitle: sanitizeFilenamePath(withoutTitleRaw, os),
	}
}

export interface FilenameTemplateOptionsElements {
	presetSelect: HTMLSelectElement
	patternInput: HTMLInputElement
	missingTitleSelect: HTMLSelectElement
	previewEl: HTMLElement
}

export function bindFilenameTemplateOptions(
	elements: FilenameTemplateOptionsElements,
	saveTemplate: (value: string) => unknown,
	getOS: () => FilenameOS = () => 'win',
) {
	const { presetSelect, patternInput, missingTitleSelect, previewEl } = elements

	const refresh = () => {
		presetSelect.value = matchFilenameTemplatePreset(patternInput.value)
		const mode = (missingTitleSelect.value === 'empty' ? 'empty' : 'strip') as FilenameMissingTitleMode
		const { withTitle, withoutTitle } = renderFilenameTemplatePreview(patternInput.value, mode, getOS())
		previewEl.textContent = /%title/.test(patternInput.value)
			? `${withTitle}  |  ${withoutTitle}`
			: withTitle
	}

	presetSelect.addEventListener('change', () => {
		if (presetSelect.value === 'custom') {
			patternInput.focus?.()
			refresh()
			return
		}
		const preset = FILENAME_TEMPLATE_PRESETS.find(p => p.id === presetSelect.value)
		if (!preset) return
		patternInput.value = preset.template
		void saveTemplate(preset.template)
		refresh()
	})

	patternInput.addEventListener('input', refresh)
	patternInput.addEventListener('change', refresh)
	missingTitleSelect.addEventListener('change', refresh)

	refresh()
	return { refresh }
}
