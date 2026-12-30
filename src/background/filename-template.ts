import { TaskData, FilenameMetadata } from "../common/task-data.js";
import { S } from "./settings.js";
import { DEFAULT_FILENAME_TEMPLATE } from "../common/settings.js";
import { parseURLEncodedFilename } from "./content-disposition.js";
import {
	hasFilenameTemplateToken,
	resolveFilenameTemplateString,
} from "../common/filename-template.js";
import { sanitizeFilenamePath } from "../common/filename-sanitize.js";

export let platformOS: browser.runtime.PlatformOs = 'win'
export const filenameRequirementsInitialized =
	browser.runtime.getPlatformInfo().then(({ os }) => { platformOS = os })

export function resolveFilenameTemplate(data: TaskData) {
	return resolveFilename(data).filename
}

export function resolveFilename(data: TaskData) {
	const originalFilename = resolveFilenameTemplateString(data, {
		defaultTemplate: S.filenameTemplate || DEFAULT_FILENAME_TEMPLATE,
		missingTitleMode: S.filenameMissingTitleMode,
		decodeURIComponentFn: parseURLEncodedFilename,
	})
	const template = data.filenameTemplate || S.filenameTemplate || DEFAULT_FILENAME_TEMPLATE
	const filenameMetadata: FilenameMetadata = /\*text(?:\.|\*)/i.test(template)
		? { name: data.text || '', source: 'text', encoding: 'unicode', decoded: true }
		: !hasFilenameTemplateToken(template)
			? { name: originalFilename, source: 'template', encoding: 'unicode', decoded: true }
			: data.filenameMetadata || { name: originalFilename, source: 'url', encoding: 'utf-8', decoded: true }
	return { originalFilename, filename: sanitizeFilenamePath(originalFilename, platformOS), filenameMetadata }
}
