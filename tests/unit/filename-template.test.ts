import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv } from '../helpers/webext-env.js'
import { localSettings } from '../../src/background/settings.js'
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
