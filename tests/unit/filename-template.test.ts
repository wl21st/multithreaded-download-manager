import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv } from '../helpers/webext-env.js'
import { localSettings } from '../../src/background/settings.js'
import { sanitizeFilenamePath } from "../../src/common/filename-sanitize.js"
import { TaskData } from '../../src/common/task-data.js'
import {
	resolveFilenameTemplate,
	filenameRequirementsInitialized,
} from '../../src/background/filename-template.js'
import {
	FILENAME_TEMPLATE_PRESETS,
	buildFilenameTemplateSuggestions,
	hasFilenameTemplateToken,
	matchFilenameTemplatePreset,
	scoreFilenameHumanEntropy,
} from '../../src/common/filename-template.js'

const TEMPLATE_MOD_PATH = '../../src/background/filename-template.js'

async function loadResolverForOS(os: browser.runtime.PlatformOs) {
	webextEnv.setPlatformOS(os)
	const mod = await import(`${TEMPLATE_MOD_PATH}?os=${os}`) as typeof import('../../src/background/filename-template.js')
	await mod.filenameRequirementsInitialized
	return mod.resolveFilenameTemplate
}

describe('src/background/filename-template.ts', () => {
	afterEach(async () => {
		webextEnv.setPlatformOS('win')
		await webextEnv.setStorage({
			filenameTemplate: '*name*',
			filenameMissingTitleMode: 'strip',
		})
	})

	function makeData(overrides: Partial<TaskData> = {}): TaskData {
		return {
			...TaskData.default(),
			url: 'https://cdn.example.com:8443/downloads/archive%20v1.tar.gz?token=abc',
			referrer: 'https://ref.example.org/page/index.html',
			creationDate: new Date(2026, 2, 5, 7, 8, 9), // 2026-03-05 07:08:09 local time
			inum: 4,
			text: 'custom-label.zip',
			...overrides,
		}
	}

	it('resolves *name*, *base*, *ext*, *url*, *referer*, *host*, *inum*, *text*, and **', async () => {
		await localSettings.initialization
		await filenameRequirementsInitialized

		assert.equal(resolveFilenameTemplate(makeData({ filenameTemplate: '*name*' })), 'archive v1.tar.gz')
		assert.equal(resolveFilenameTemplate(makeData({ filenameTemplate: '*base*' })), 'archive v1.tar')
		// Standalone *ext* starts with '.', which fixOSFilename replaces with '_' (Firefox restriction)
		assert.equal(resolveFilenameTemplate(makeData({ filenameTemplate: '*ext*' })), '_gz')
		assert.equal(resolveFilenameTemplate(makeData({ filenameTemplate: 'file*ext*' })), 'file.gz')
		assert.equal(
			resolveFilenameTemplate(makeData({
				filenameTemplate: '*name*',
				substituteFilename: 'server-name.iso',
			})),
			'server-name.iso'
		)
		assert.equal(
			resolveFilenameTemplate(makeData({ filenameTemplate: '*url*' })),
			'cdn.example.com_8443/downloads/archive v1.tar.gz'
		)
		assert.equal(
			resolveFilenameTemplate(makeData({ filenameTemplate: '*url.host*' })),
			'cdn.example.com_8443'
		)
		assert.equal(
			resolveFilenameTemplate(makeData({ filenameTemplate: '*host*' })),
			'cdn.example.com_8443'
		)
		assert.equal(
			resolveFilenameTemplate(makeData({ filenameTemplate: '*referer.host*' })),
			'ref.example.org'
		)
		assert.equal(
			resolveFilenameTemplate(makeData({ filenameTemplate: '*referer.name*' })),
			'index.html'
		)
		assert.equal(
			resolveFilenameTemplate(makeData({ filenameTemplate: '*inum.00*-*text.base**ext*' })),
			'04-custom-label.gz'
		)
		assert.equal(
			resolveFilenameTemplate(makeData({ filenameTemplate: 'a**b' })),
			'a_b' // '*' replaced by '_' on Windows
		)
	})

	it('resolves date/time expressions and *00* padding', async () => {
		await localSettings.initialization
		await filenameRequirementsInitialized

		const result = resolveFilenameTemplate(makeData({
			filenameTemplate: '*year*-*month.00*-*day.00*_*hour.00*-*minute.00*-*second.00*',
		}))
		assert.equal(result, '2026-03-05_07-08-09')
	})

	it('falls back to S.filenameTemplate for empty or directory-ending templates and handles errors', async () => {
		await localSettings.initialization
		await filenameRequirementsInitialized
		await webextEnv.setStorage({ filenameTemplate: '*base*.bin' })

		assert.equal(resolveFilenameTemplate(makeData({ filenameTemplate: '' })), 'archive v1.tar.bin')
		assert.equal(resolveFilenameTemplate(makeData({ filenameTemplate: 'sub/' })), 'sub/archive v1.tar.bin')
		assert.equal(resolveFilenameTemplate(makeData({ filenameTemplate: '*unknownExpr*' })), '_UNKNOWN_')
		assert.equal(resolveFilenameTemplate(makeData({ url: 'not-a-url', filenameTemplate: '*name*' })), '_URL_')
	})

	it('sanitizes illegal characters, .. traversal, leading/trailing dots, and Windows device names', async () => {
		const resolveWin = await loadResolverForOS('win')
		assert.equal(
			resolveWin(makeData({ filenameTemplate: 'a:b*c"d?e<f>g|h' })),
			"a-b_c'd_e(f)g_h"
		)
		assert.equal(
			resolveWin(makeData({ filenameTemplate: 'dir/../../escape/.hidden./file.' })),
			'escape/_hidden_/file_'
		)
		assert.equal(
			resolveWin(makeData({ filenameTemplate: 'CON/NUL.txt/com1/LPT2.log' })),
			'CON_/NUL_.txt/com1_/LPT2_.log'
		)
		assert.equal(
			resolveWin(makeData({ filenameTemplate: '../..' })),
			'Download'
		)

		const resolveAndroid = await loadResolverForOS('android')
		assert.equal(
			resolveAndroid(makeData({ filenameTemplate: 'a;b,c+d=e[f]g:h' })),
			'a b c-d-e(f)g-h'
		)

		const resolveLinux = await loadResolverForOS('linux')
		assert.equal(
			resolveLinux(makeData({ filenameTemplate: 'a:b?c*d<e>f|g/CON.txt' })),
			'a-b?c*d<e>f|g/CON.txt'
		)
	})
})

describe('Unicode export filename validation', () => {
	it('preserves valid multilingual scripts, normalization forms and ideographic spaces', async () => {
		const resolve = await loadResolverForOS('win')
		for (const name of ['中文_日本語_한글.zip', '𠀀𠀁_한_é　　全角！.zip', 'é.zip', 'é.zip', '😸.zip', '𰀀.zip']) {
			assert.equal(resolve({ ...TaskData.default(), url: 'https://example.com/a', filenameTemplate: name }), name)
		}
	})
	it('keeps trusted subfolders while containing server names and percent-decoded segments', async () => {
		const resolve = await loadResolverForOS('win')
		const base = { ...TaskData.default(), url: 'https://example.com/a%252Fb%2Fc.zip', filenameTemplate: 'trusted/*name*' }
		assert.equal(resolve(base), 'trusted/a_2Fb_c.zip')
		assert.equal(resolve({ ...base, substituteFilename: '../中文\\file%2F.zip' }), 'trusted/___中文_file_2F.zip')
		assert.equal(resolve({ ...base, filenameTemplate: 'trusted/*text*', text: '../中文/file.zip' }), 'trusted/___中文_file.zip')
	})
	it('repairs hidden formats, percent signs, whitespace and device names minimally', async () => {
		const resolve = await loadResolverForOS('win')
		for (const [input, output] of [
			['中文\u200B\u202E.zip', '中文__.zip'], ['中文\u00A0file.z ip', '中文 file.zip'],
			['CON.txt', 'CON_.txt'], ['COM¹.txt', 'COM¹_.txt'], ['中文\0x.zip', '中文_x.zip'],
			['a .txt', 'a_.txt'], ['a%2F.zip', 'a_2F.zip'], ['中文.desktop', '中文.desktop.download'],
		]) assert.equal(resolve({ ...TaskData.default(), url: 'https://example.com/a', filenameTemplate: input }), output)
	})
	it('bounds multibyte names without breaking graphemes or extensions and discriminates collisions', async () => {
		const resolve = await loadResolverForOS('win')
		const data = (name: string) => ({ ...TaskData.default(), url: 'https://example.com/a', filenameTemplate: name })
		for (const cluster of ['𠀀', 'é', '한']) {
			const result = resolve(data(cluster.repeat(150) + '.zip'))
			assert.ok(new TextEncoder().encode(result).length <= 230)
			assert.ok(result.endsWith('.zip'))
			const prefix = result.replace(/-[a-f0-9]{8}\.zip$/, '')
			assert.equal(prefix, cluster.repeat(prefix.length / cluster.length))
			assert.equal(result, resolve(data(cluster.repeat(150) + '.zip')))
		}
		assert.notEqual(resolve(data('中'.repeat(150) + 'a.zip')), resolve(data('中'.repeat(150) + 'b.zip')))
		const path = resolve(data(('中文'.repeat(40) + '/').repeat(3) + 'file.zip'))
		assert.ok(path.length <= 240)
		assert.equal(path.split('/').length, 4)
	})
})

it('keeps grapheme boundaries on older Firefox without Intl.Segmenter', () => {
	const descriptor = Object.getOwnPropertyDescriptor(Intl, 'Segmenter')
	Object.defineProperty(Intl, 'Segmenter', { value: undefined, configurable: true })
	try {
		for (const cluster of ['é', '한', '🇨🇳', '👍🏽']) {
			const result = sanitizeFilenamePath(cluster.repeat(150) + '.zip', 'linux')
			const prefix = result.replace(/-[a-f0-9]{8}\.zip$/, '')
			assert.ok(prefix.length > 0)
			assert.equal(prefix, cluster.repeat(prefix.length / cluster.length))
		}
	} finally {
		if (descriptor) Object.defineProperty(Intl, 'Segmenter', descriptor)
	}
})

it('loads category fallbacks when Unicode property regexes are unsupported', async () => {
	const NativeRegExp = RegExp
	;(globalThis as any).RegExp = function(pattern: string, flags: string) {
		if (String(pattern).includes('\\p{')) throw new SyntaxError('unsupported Unicode property escape')
		return new NativeRegExp(pattern, flags)
	}
	try {
		const categoryModule = '../../src/common/filename-unicode.js'
		const categories = await import(`${categoryModule}?legacy`) as typeof import('../../src/common/filename-unicode.js')
		assert.ok(categories.unicodeMark.test('́'))
		assert.ok(categories.unicodeFormat.test('\u202E'))
		assert.ok(categories.unicodeSpace.test('　'))
	} finally { (globalThis as any).RegExp = NativeRegExp }
})

it('rejects paths whose extension budgets leave no shortening room', () => {
	const component = '𠀀'.repeat(60) + '.' + '𠀀'.repeat(16)
	assert.throws(() => sanitizeFilenamePath(Array(10).fill(component).join('/'), 'win'),
		/Filename path exceeds export limits/)
})

describe('%title placeholder, presets, and missing-title handling', () => {
	function makeTitleData(overrides: Partial<TaskData> = {}): TaskData {
		return {
			...TaskData.default(),
			url: 'https://cdn.example.com/files/file.zip',
			creationDate: new Date(2026, 11, 4, 9, 5, 3),
			tabTitle: 'Release Notes',
			...overrides,
		}
	}

	it('expands %title in filenames and subfolders while rejecting *title*', async () => {
		await localSettings.initialization
		await filenameRequirementsInitialized

		assert.equal(
			resolveFilenameTemplate(makeTitleData({ filenameTemplate: '%title - *name*' })),
			'Release Notes - file.zip'
		)
		assert.equal(
			resolveFilenameTemplate(makeTitleData({ filenameTemplate: '%title/*name*' })),
			'Release Notes/file.zip'
		)
		assert.equal(
			resolveFilenameTemplate(makeTitleData({ filenameTemplate: '*title*' })),
			'_UNKNOWN_'
		)
	})

	it('mixes %title with *...* tokens without cross-injection or breaking literal % sanitization', async () => {
		await localSettings.initialization
		await filenameRequirementsInitialized

		assert.equal(
			resolveFilenameTemplate(makeTitleData({
				filenameTemplate: '*year*-*month.00*_%title_*base**ext*',
			})),
			'2026-12_Release Notes_file.zip'
		)
		assert.equal(
			resolveFilenameTemplate(makeTitleData({
				filenameTemplate: '%title - 100% - %20 - *name*',
			})),
			'Release Notes - 100_ - _20 - file.zip'
		)
		// *...* inside tabTitle is treated as literal text, not template expression
		assert.equal(
			resolveFilenameTemplate(makeTitleData({
				tabTitle: 'Use *name* safely',
				filenameTemplate: '%title - *name*',
			})),
			'Use _name_ safely - file.zip'
		)
		// %title inside substituteFilename is not re-expanded as tabTitle
		assert.equal(
			resolveFilenameTemplate(makeTitleData({
				tabTitle: 'Tab Title',
				substituteFilename: '%title-server.zip',
				filenameTemplate: '*name*',
			})),
			'_title-server.zip'
		)
	})

	it('sanitizes slashes, traversal, and punctuation in tabTitle while preserving Unicode', async () => {
		const resolveWin = await loadResolverForOS('win')
		assert.equal(
			resolveWin(makeTitleData({
				tabTitle: '../项目/Part: 1?',
				filenameTemplate: '%title - *name*',
			})),
			'___项目_Part- 1_ - file.zip'
		)
	})

	it('applies strip mode (default) and empty mode when tabTitle is missing or whitespace', async () => {
		await localSettings.initialization
		await filenameRequirementsInitialized

		for (const tabTitle of [undefined, '', '   ']) {
			for (const filenameTemplate of [
				'%title - *name*',
				'*base*_%title*ext*',
				'-%title-*name*',
				'%title *name*',
				'%title/*name*',
			]) {
				assert.equal(
					resolveFilenameTemplate(makeTitleData({ tabTitle, filenameTemplate })),
					'file.zip',
					`Expected strip mode to resolve "${filenameTemplate}" to file.zip`
				)
			}
			assert.equal(
				resolveFilenameTemplate(makeTitleData({ tabTitle, filenameTemplate: 'sub/%title/*name*' })),
				'sub/file.zip'
			)
		}

		await webextEnv.setStorage({ filenameMissingTitleMode: 'empty' })
		assert.equal(
			resolveFilenameTemplate(makeTitleData({ tabTitle: undefined, filenameTemplate: '[%title] *name*' })),
			'[] file.zip'
		)
		assert.equal(
			resolveFilenameTemplate(makeTitleData({ tabTitle: undefined, filenameTemplate: '%title - *name*' })),
			'_- file.zip'
		)
	})

	it('matches presets and detects dynamic template tokens including %title', () => {
		assert.equal(FILENAME_TEMPLATE_PRESETS[0].template, '*name*')
		assert.equal(matchFilenameTemplatePreset('*name*'), 'default')
		assert.equal(matchFilenameTemplatePreset(''), 'default')
		assert.equal(matchFilenameTemplatePreset('%title/*name*'), 'titleFolder')
		assert.equal(matchFilenameTemplatePreset('*host*/*name*'), 'hostFolder')
		assert.equal(matchFilenameTemplatePreset('%title_*base**ext*'), 'custom')

		assert.equal(hasFilenameTemplateToken('%title'), true)
		assert.equal(hasFilenameTemplateToken('%title - *name*'), true)
		assert.equal(hasFilenameTemplateToken('*name*'), true)
		assert.equal(hasFilenameTemplateToken('plain-folder'), false)
	})
})

describe('Top 5 human-entropy filename suggestions', () => {
	const fixedDate = new Date(2026, 11, 7, 10, 20, 30)

	it('ranks descriptive %title candidates above generic, numeric, and hash filenames', () => {
		for (const url of [
			'https://cdn.example.com/download?id=99',
			'https://cdn.example.com/files/12345678.pdf',
			'https://cdn.example.com/files/a9f4c2e8b1d07394.bin',
		]) {
			const suggestions = buildFilenameTemplateSuggestions({
				url,
				tabTitle: 'Release Notes',
				creationDate: fixedDate,
				os: 'win',
			})
			assert.ok(suggestions.length > 0 && suggestions.length <= 5)
			assert.equal(suggestions[0].presetId, 'titlePrefix')
			assert.ok(suggestions[0].resolved.startsWith('Release Notes - '))
		}
	})

	it('prefers clean descriptive filenames over boilerplate tab titles and duplicates', () => {
		const boilerplate = buildFilenameTemplateSuggestions({
			url: 'https://releases.ubuntu.com/24.04/ubuntu-24.04.1-desktop-amd64.iso',
			tabTitle: 'Index of /24.04',
			creationDate: fixedDate,
			os: 'win',
		})
		assert.equal(boilerplate[0].presetId, 'default')
		assert.equal(boilerplate[0].resolved, 'ubuntu-24.04.1-desktop-amd64.iso')

		const duplicateTitle = buildFilenameTemplateSuggestions({
			url: 'https://cdn.example.com/Quarterly-Report-2026.pdf',
			tabTitle: 'Quarterly Report 2026',
			creationDate: fixedDate,
			os: 'win',
		})
		assert.equal(duplicateTitle[0].presetId, 'default')
		assert.equal(duplicateTitle[0].resolved, 'Quarterly-Report-2026.pdf')
	})

	it('penalizes UUIDs without counting their fragments as words in prefixed names', () => {
		const id = '550e8400-e29b-41d4-a716-446655440000'
		assert.equal(scoreFilenameHumanEntropy(`${id}.pdf`), -8)
		assert.equal(scoreFilenameHumanEntropy(`Budget - ${id}.pdf`, { presetId: 'titlePrefix' }),
			scoreFilenameHumanEntropy('Budget.pdf', { presetId: 'titlePrefix' }) - 4)
		assert.ok(scoreFilenameHumanEntropy(`2026-12-07_${id}.pdf`, { presetId: 'datePrefix' }) < 0)
	})

	it('uses substituteFilename, deduplicates collapsed outputs, caps at 5, and respects remembered tie-breaker', () => {
		const noTitle = buildFilenameTemplateSuggestions({
			url: 'https://cdn.example.com/download?id=1',
			substituteFilename: 'Annual_Budget_Summary.xlsx',
			creationDate: fixedDate,
			os: 'win',
		})
		assert.equal(noTitle[0].presetId, 'default')
		assert.equal(noTitle[0].resolved, 'Annual_Budget_Summary.xlsx')
		assert.equal(new Set(noTitle.map(s => s.resolved)).size, noTitle.length)

		const tiedWithRemembered = buildFilenameTemplateSuggestions({
			url: 'https://cdn.example.com/download.zip',
			tabTitle: 'Project Archive',
			rememberedPresetId: 'titleFolder',
			creationDate: fixedDate,
			os: 'win',
		})
		assert.equal(tiedWithRemembered[0].presetId, 'titleFolder')
		assert.equal(tiedWithRemembered[0].resolved, 'Project Archive/download.zip')

		assert.ok(
			scoreFilenameHumanEntropy('中文文档.pdf') > scoreFilenameHumanEntropy('a9f4c2e8b1d07394.pdf')
		)
	})
})
