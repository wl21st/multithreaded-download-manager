import { TaskData } from "./task-data.js";
import { ExtendableError } from "../util/error.js";
import { DEFAULT_FILENAME_TEMPLATE, FilenameMissingTitleMode } from "./settings.js";
import { FilenameOS, sanitizeFilenamePath } from "../background/filename.js";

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

export function resolvePlainClickFilenameTemplate(mode: string | undefined): string | undefined {
	if (!mode || mode === 'global') return undefined
	return FILENAME_TEMPLATE_PRESETS.find(preset => preset.id === mode)?.template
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

export interface FilenameSuggestionCandidate {
	template: string
	resolved: string
	presetId?: FilenameTemplatePreset['id']
	score: number
}

export interface BuildFilenameSuggestionsOptions extends FilenameTemplateResolveOptions {
	url?: string
	referrer?: string
	tabTitle?: string
	substituteFilename?: string
	text?: string
	inum?: number
	prefilledFilename?: string
	rememberedPresetId?: FilenameTemplatePreset['id'] | string
	creationDate?: Date
	os?: FilenameOS
	limit?: number
}

const GENERIC_FILENAME_STEMS = new Set([
	'download', 'downloads', 'file', 'files', 'attachment', 'document', 'doc',
	'export', 'output', 'index', 'default', 'untitled', 'blob', 'data',
	'temp', 'tmp', 'get', 'fetch', 'archive', 'media', 'video', 'audio',
	'image', 'img', 'content', 'asset', 'view', 'open', 'raw', 'bin',
])

const BOILERPLATE_TITLE_WORDS = new Set([
	'about', 'blank', 'untitled', 'loading', 'downloading', 'redirect',
	'redirecting', 'index', 'of', 'home', 'page', 'error', '404', 'welcome',
	'portal',
])

const HOST_NOISE_WORDS = new Set([
	'www', 'cdn', 'dl', 'files', 'static', 'assets', 'api',
	'com', 'org', 'net', 'io', 'co', 'edu', 'gov',
])

const UUID_RE = /(^|[^a-z0-9])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=$|[^a-z0-9])/gi
const OPAQUE_HEX_RE = /^(?:0x)?[0-9a-f]{10,}$/i
const DIGITS_ONLY_RE = /^[\d\s._-]+$/
const NON_ASCII_WORD_RE = /[^\x00-\x7F\u2000-\u206F\u3000-\u303F\uFF00-\uFFEF]/

function scoreTextSegment(
	text: string,
	seenWords: Set<string>,
	opts: { isFileStem?: boolean; isHost?: boolean; isDate?: boolean } = {},
): number {
	const trimmed = text.trim()
	if (!trimmed) return 0
	let score = 0
	const withoutUUIDs = trimmed.replace(UUID_RE, () => {
		score -= 4
		return ' '
	})
	if (opts.isFileStem) {
		if (!withoutUUIDs.trim() || OPAQUE_HEX_RE.test(trimmed) || DIGITS_ONLY_RE.test(trimmed)) {
			return -8
		}
		if (GENERIC_FILENAME_STEMS.has(trimmed.toLowerCase())) {
			return -6
		}
	}

	let readableWordsHere = 0
	const tokens = withoutUUIDs.split(/[\s._\-/\\,;:()[\]{}]+/).filter(Boolean)
	for (const tok of tokens) {
		const lower = tok.toLowerCase()
		if (OPAQUE_HEX_RE.test(tok)) {
			score -= 4
			continue
		}
		if (DIGITS_ONLY_RE.test(tok)) {
			if (tok.length >= 6) score -= 2
			else if (!opts.isDate && (readableWordsHere > 0 || seenWords.size > 0)) score += 0.5
			continue
		}
		if (opts.isFileStem && GENERIC_FILENAME_STEMS.has(lower)) {
			score -= 3
			continue
		}
		if (BOILERPLATE_TITLE_WORDS.has(lower)) {
			score -= 2
			continue
		}
		if (opts.isHost && HOST_NOISE_WORDS.has(lower)) {
			continue
		}
		if (seenWords.has(lower)) continue

		if (NON_ASCII_WORD_RE.test(tok)) {
			seenWords.add(lower)
			if (seenWords.size <= 8) {
				score += opts.isHost ? 2 : 4.5
				readableWordsHere++
			}
			continue
		}

		const asciiLetters = tok.replace(/[^a-zA-Z]/g, '')
		if (asciiLetters.length >= 2) {
			seenWords.add(lower)
			if (seenWords.size <= 8) {
				if (opts.isHost) {
					score += 2
				} else if (asciiLetters.length >= 4 && !/[aeiouy]/i.test(asciiLetters)) {
					score += 1
				} else {
					score += 4
					readableWordsHere++
				}
			}
		} else if (!opts.isDate && seenWords.size > 0) {
			score += 0.5
		}
	}
	if (opts.isDate && readableWordsHere === 0) {
		score += 0.5
	}
	return score
}

export function scoreFilenameHumanEntropy(
	resolvedPath: string,
	options: {
		presetId?: FilenameTemplatePreset['id']
		isRemembered?: boolean
	} = {},
): number {
	const segments = resolvedPath.split('/').filter(Boolean)
	if (!segments.length) return -100

	const fileSeg = segments[segments.length - 1]
	const folderSegs = segments.slice(0, -1)
	const fileStem = fileSeg.replace(/\.[^./\\\s-]{1,16}$/, '') || fileSeg

	const seenWords = new Set<string>()
	const isDatePreset = options.presetId === 'datePrefix' || options.presetId === 'dateFolder'
	let score = scoreTextSegment(fileStem, seenWords, {
		isFileStem: true,
		isDate: isDatePreset && folderSegs.length === 0,
	})

	for (let i = 0; i < folderSegs.length; i++) {
		score += scoreTextSegment(folderSegs[i], seenWords, {
			isHost: options.presetId === 'hostFolder' && i === 0,
			isDate: options.presetId === 'dateFolder' && i === 0,
		})
	}

	if (folderSegs.length > 0) {
		score -= 1.5 * folderSegs.length
	} else if (options.presetId === 'titlePrefix' || options.presetId === 'datePrefix') {
		score -= 0.5
	} else if (score >= 6) {
		// Clean, already-descriptive standalone filenames avoid needless wrapping.
		score += 3
	}

	if (options.isRemembered) {
		score += 1
	}
	return score
}

export function buildFilenameTemplateSuggestions(
	options: BuildFilenameSuggestionsOptions,
): FilenameSuggestionCandidate[] {
	const url = (options.url || '').trim()
	const { substituteFilename, defaultTemplate, missingTitleMode, decodeURIComponentFn } = options
	const prefilledFilename = (options.prefilledFilename || '').trim() || undefined
	const tabTitle = (options.tabTitle || '').trim() || undefined
	const os = options.os || 'win'
	const limit = Math.max(1, options.limit ?? 5)

	if (!url && !substituteFilename && !prefilledFilename) return []

	const baseData: TaskData = {
		...TaskData.default(),
		url: url || 'https://example.invalid/download',
		referrer: options.referrer,
		text: options.text,
		inum: options.inum ?? 1,
		creationDate: options.creationDate || new Date(),
		tabTitle,
		substituteFilename,
	}

	const rawCandidates: Array<{ template: string; presetId?: FilenameTemplatePreset['id']; priority: number }> = []
	for (const preset of FILENAME_TEMPLATE_PRESETS) {
		const isRemembered = options.rememberedPresetId === preset.id
		rawCandidates.push({
			template: preset.template,
			presetId: preset.id,
			priority: isRemembered ? 4 : preset.id === 'default' ? 3 : 2,
		})
	}
	if (prefilledFilename) {
		rawCandidates.push({
			template: prefilledFilename,
			priority: 1,
		})
	}

	const deduped = new Map<string, FilenameSuggestionCandidate & { priority: number }>()
	for (const item of rawCandidates) {
		if (!url && item.template !== prefilledFilename && !substituteFilename) continue
		const rawResolved = resolveFilenameTemplateString(
			{ ...baseData, filenameTemplate: item.template },
			{ defaultTemplate, missingTitleMode, decodeURIComponentFn },
		)
		if (!rawResolved || rawResolved === '_URL_' || rawResolved === '_ERROR_') continue

		let sanitized: string
		try {
			sanitized = sanitizeFilenamePath(rawResolved, os)
		} catch {
			continue
		}
		if (!sanitized) continue

		const isRemembered = Boolean(item.presetId && options.rememberedPresetId === item.presetId)
		const score = scoreFilenameHumanEntropy(sanitized, {
			presetId: item.presetId,
			isRemembered,
		})

		const existing = deduped.get(sanitized)
		if (!existing || score > existing.score || (score === existing.score && item.priority > existing.priority)) {
			deduped.set(sanitized, {
				template: item.template,
				resolved: sanitized,
				...(item.presetId ? { presetId: item.presetId } : {}),
				score,
				priority: item.priority,
			})
		}
	}

	return [...deduped.values()]
		.sort((a, b) => b.score - a.score || b.priority - a.priority)
		.slice(0, limit)
		.map(({ template, resolved, presetId, score }) => ({
			template,
			resolved,
			...(presetId ? { presetId } : {}),
			score,
		}))
}
