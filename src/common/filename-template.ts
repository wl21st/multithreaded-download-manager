import { TaskData } from "./task-data.js";
import { ExtendableError } from "../util/error.js";
import { DEFAULT_FILENAME_TEMPLATE, FilenameMissingTitleMode } from "./settings.js";

class FilenameTemplateError extends ExtendableError { }

export interface FilenameTemplatePreset {
	id: 'default' | 'titlePrefix' | 'titleFolder' | 'hostFolder' | 'datePrefix' | 'dateFolder'
	template: string
	labelKey: keyof I18nMessages
}

export const FILENAME_TEMPLATE_PRESETS: readonly FilenameTemplatePreset[] = [
	{ id: 'default', template: DEFAULT_FILENAME_TEMPLATE, labelKey: 'filenamePresetDefault' },
	{ id: 'titlePrefix', template: '%title - *name*', labelKey: 'filenamePresetTitlePrefix' },
	{ id: 'titleFolder', template: '%title/*name*', labelKey: 'filenamePresetTitleFolder' },
	{ id: 'hostFolder', template: '*host*/*name*', labelKey: 'filenamePresetHostFolder' },
	{ id: 'datePrefix', template: '*year*-*month.00*-*day.00*_*name*', labelKey: 'filenamePresetDatePrefix' },
	{ id: 'dateFolder', template: '*year*-*month.00*-*day.00*/*name*', labelKey: 'filenamePresetDateFolder' },
]

export const FILENAME_TEMPLATE_PLACEHOLDERS = [
	'%title', '*name*', '*base*', '*ext*', '*host*', '*text*',
	'*year*', '*month.00*', '*day.00*', '*hour.00*', '*minute.00*', '*second.00*', '*inum.00*',
] as const

export function matchFilenameTemplatePreset(template: string): FilenameTemplatePreset['id'] | 'custom' {
	const effective = template.trim() ? template : DEFAULT_FILENAME_TEMPLATE
	return FILENAME_TEMPLATE_PRESETS.find(preset => preset.template === effective)?.id ?? 'custom'
}

export function hasFilenameTemplateToken(template: string) {
	return /\*[\w.]+\*|%title/.test(template)
}

function defaultDecodeURIComponent(value: string) {
	try { return decodeURIComponent(value) } catch { return value }
}

function stripMissingTitleToken(template: string) {
	const parts = template.split(/([\\/])/)
	const kept: string[] = []
	let droppedTrailingSegment = false
	for (let i = 0; i < parts.length; i += 2) {
		const seg = parts[i]
		const sep = parts[i + 1] || ''
		const hadTitle = /%title/.test(seg)
		let next = seg
		if (hadTitle) {
			if (/^[ \t]*%title[ \t]*$/.test(seg)) {
				next = ''
			} else {
				next = seg.replace(/(?:[ \t]*[-_]+[ \t]*)?%title(?:[ \t]*[-_]+[ \t]*)?/g, '')
				if (/^%title[ \t]+/.test(seg)) next = next.replace(/^[ \t]+/, '')
				if (/[ \t]+%title$/.test(seg)) next = next.replace(/[ \t]+$/, '')
			}
			if (!next) {
				droppedTrailingSegment = i + 2 >= parts.length
				continue
			}
		}
		droppedTrailingSegment = false
		kept.push(next, sep)
	}
	if (droppedTrailingSegment && kept.length >= 2) {
		kept.pop()
	}
	return kept.join('')
}

export interface FilenameTemplateResolveOptions {
	defaultTemplate?: string
	missingTitleMode?: FilenameMissingTitleMode
	decodeURIComponentFn?: (value: string) => string
}

export class FilenameTemplateResolver {
	private data!: TaskData
	private decodeURIComponentFn: (value: string) => string = defaultDecodeURIComponent
	private str = ''
	private firstExpr = false

	private putURL(url?: string) {
		if (!url) { this.str = ''; return }
		try {
			const obj = new URL(url)
			this.str = (obj.host.replace(/:/g, '_') +
				obj.pathname.split('/').map(v => this.decodeURIComponentFn(v).replace(/[\\/]/g, '_')).join('/').replace(/\/*$/, ''))
		} catch { throw new FilenameTemplateError('_URL_') }
	}

	resolve(data: TaskData, options: FilenameTemplateResolveOptions = {}) {
		this.data = data
		this.decodeURIComponentFn = options.decodeURIComponentFn || defaultDecodeURIComponent
		const defaultTemplate = options.defaultTemplate || DEFAULT_FILENAME_TEMPLATE
		const missingTitleMode = options.missingTitleMode || 'strip'

		let ft = this.data.filenameTemplate || ''
		if (!ft || ft.endsWith('/') || ft.endsWith('\\'))
			ft += defaultTemplate

		const title = (this.data.tabTitle || '').trim()
		if (!title && missingTitleMode === 'strip' && /%title/.test(ft)) {
			ft = stripMissingTitleToken(ft)
		}
		const safeTitle = title ? title.replace(/[\\/]/g, '_') : ''

		return ft.replace(/%title|\*([\w.]*)\*/g, (match, e?: string) => {
			if (match === '%title') return safeTitle
			try {
				if (!e) return '*'
				this.putURL(this.data.url)
				this.firstExpr = true
				const exprs = e.split('.')
				for (const expr of exprs) {
					const key = 'expr_' + expr.toLowerCase()
					if (!(key in this)) throw new FilenameTemplateError('_UNKNOWN_')
					void (this as any)[key]()
					this.firstExpr = false
				}
				return this.str
			} catch (err) {
				if (err instanceof FilenameTemplateError) return err.message
				return '_ERROR_'
			}
		})
	}

	protected expr_name() {
		if (this.firstExpr && this.data.substituteFilename) {
			this.str = this.data.substituteFilename.replace(/[\\/]/g, '_')
			return
		}
		this.str = this.str.replace(/[\\\/]*$/, '').replace(/.*[\\\/]/, '')
	}

	protected expr_base() {
		this.expr_name()
		this.str = this.str.replace(/\.[^.]*$/, '')
	}

	protected expr_ext() {
		this.expr_name()
		this.str = (this.str.match(/\.[^.]*$/) || [''])[0]
	}

	protected expr_url() { this.putURL(this.data.url) }
	protected expr_referer() { this.putURL(this.data.referrer) }

	protected expr_host() { this.str = this.str.replace(/\/.*/, '') }

	protected expr_inum() { this.str = '' + this.data.inum }

	protected expr_year() { this.str = '' + this.data.creationDate.getFullYear() }
	protected expr_month() { this.str = '' + (this.data.creationDate.getMonth() + 1) }
	protected expr_day() { this.str = '' + this.data.creationDate.getDate() }
	protected expr_hour() { this.str = '' + this.data.creationDate.getHours() }
	protected expr_minute() { this.str = '' + this.data.creationDate.getMinutes() }
	protected expr_second() { this.str = '' + this.data.creationDate.getSeconds() }

	protected expr_00() {
		while (this.str.length < 2) this.str = '0' + this.str
	}

	protected expr_text() { this.str = (this.data.text || '').replace(/[\\/]/g, '_') }
}

export function resolveFilenameTemplateString(
	data: TaskData,
	options: FilenameTemplateResolveOptions = {},
) {
	return new FilenameTemplateResolver().resolve(data, options)
}
