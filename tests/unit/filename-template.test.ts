import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv } from '../helpers/webext-env.js'
import { localSettings } from '../../src/background/settings.js'
import { sanitizeFilenamePath } from "../../src/background/filename.js"
import { TaskData } from '../../src/common/task-data.js'
import {
	resolveFilenameTemplate,
	filenameRequirementsInitialized,
} from '../../src/background/filename-template.js'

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
		await webextEnv.setStorage({ filenameTemplate: '*name*' })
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
