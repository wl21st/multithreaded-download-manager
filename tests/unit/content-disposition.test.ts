import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv } from '../helpers/webext-env.js'
import { localSettings } from '../../src/background/settings.js'
import {
	parseContentDisposition,
	parseContentDispositionFilename,
	parseURLEncodedFilename,
} from '../../src/background/content-disposition.js'

describe('src/background/content-disposition.ts', () => {
	afterEach(async () => {
		await webextEnv.setStorage({
			legacyFilenameEncoding: '',
			legacyFilenameDetectUTF8: true,
			legacyFilenameDetectURLEncoded: true,
			legacyFilenameDetectNonStandardURLEncoded: false,
		})
	})

	describe('parseContentDisposition', () => {
		it('parses standard quoted and unquoted filenames', async () => {
			await localSettings.initialization
			assert.equal(parseContentDisposition('attachment; filename="archive.tar.gz"'), 'archive.tar.gz')
			assert.equal(parseContentDisposition('inline; filename=report.pdf'), 'report.pdf')
			assert.equal(parseContentDisposition('attachment'), undefined)
			assert.equal(parseContentDisposition(''), undefined)
		})

		it('parses RFC 5987 UTF-8 and legacy charset filenames', async () => {
			await localSettings.initialization
			assert.equal(
				parseContentDisposition(`attachment; filename*=UTF-8''%E4%B8%AD%E6%96%87%20file.txt`),
				'中文 file.txt'
			)
			assert.equal(
				parseContentDisposition(`attachment; filename*=iso-8859-1'en'caf%E9.txt`),
				'café.txt'
			)
		})

		it('prefers filename* over filename when both appear sequentially', async () => {
			await localSettings.initialization
			assert.equal(
				parseContentDisposition(`attachment; filename="fallback.txt"; filename*=UTF-8''%E2%9C%93.txt`),
				'✓.txt'
			)
			assert.equal(
				parseContentDisposition(`attachment; filename*=UTF-8''preferred.txt; filename="fallback.txt"`),
				'preferred.txt'
			)
		})

		it('finds extended filenames after unknown parameters', async () => {
			await localSettings.initialization
			assert.equal(
				parseContentDisposition(`attachment; filename="fallback.txt"; size=10; filename*=UTF-8''real.txt`),
				'real.txt'
			)
		})

		it('parses RFC 2047 Base64 (B) encoded words', async () => {
			await localSettings.initialization
			assert.equal(
				parseContentDisposition('attachment; filename="=?UTF-8?B?5Lit5paHLnR4dA==?="'),
				'中文.txt'
			)
			assert.equal(
				parseContentDisposition('attachment; filename="=?UTF-8?B?5Lit?= =?UTF-8?B?5paH?="'),
				'中文'
			)
		})

		it('decodes RFC 2047 Quoted-Printable words', async () => {
			await localSettings.initialization
			assert.equal(
				parseContentDisposition('attachment; filename="=?UTF-8?Q?hello_world?="'),
				'hello world'
			)
		})

		it('handles legacy raw UTF-8 vs configured legacyFilenameEncoding', async () => {
			await localSettings.initialization
			// UTF-8 bytes of '中文.txt' represented as Latin-1 code units
			const rawUtf8AsLatin1 = '\xE4\xB8\xAD\xE6\x96\x87.txt'
			assert.equal(
				parseContentDisposition(`attachment; filename="${rawUtf8AsLatin1}"`),
				'中文.txt'
			)

			// Disable UTF-8 detection and use iso-8859-1 fallback
			await webextEnv.setStorage({
				legacyFilenameDetectUTF8: false,
				legacyFilenameEncoding: 'iso-8859-1',
			})
			assert.equal(
				parseContentDisposition('attachment; filename="caf\xE9.txt"'),
				'café.txt'
			)
		})
	})

	describe('parseURLEncodedFilename', () => {
		it('decodes percent-encoded UTF-8 when enabled and ignores invalid sequences', async () => {
			await localSettings.initialization
			assert.equal(parseURLEncodedFilename('my%20file%2B1.zip'), 'my file+1.zip')
			assert.equal(parseURLEncodedFilename('bad%ZZname.zip'), 'bad%ZZname.zip')

			await webextEnv.setStorage({ legacyFilenameDetectURLEncoded: false })
			assert.equal(parseURLEncodedFilename('my%20file.zip'), 'my%20file.zip')
		})

		it('decodes non-standard unescape sequences when legacyFilenameDetectNonStandardURLEncoded is enabled', async () => {
			await localSettings.initialization
			await webextEnv.setStorage({
				legacyFilenameDetectURLEncoded: false,
				legacyFilenameDetectNonStandardURLEncoded: true,
				legacyFilenameEncoding: 'iso-8859-1',
			})
			assert.equal(parseURLEncodedFilename('caf%E9.txt'), 'café.txt')
		})
	})
})

 describe('filename decoding fidelity', () => {
	it('preserves decoded Unicode and quoted escapes', () => {
		for (const name of ['中文_日本語_한글.zip', '𠀀_한_é　　全角！.zip'])
			assert.equal(parseContentDisposition(`attachment; size=10; filename="${name}"`), name)
		assert.equal(parseContentDisposition('attachment; foo=1; filename="a; b\\"c.txt"'), 'a; b"c.txt')
	})
	it('retains a usable plain name when extended values are malformed', () => {
		for (const extended of ["UTF-8''%ZZ", "UTF-8''%FF", "unknown''abc", "UTF-8''", "UTF-8''%E4%B8"])
			assert.equal(parseContentDisposition(`attachment; filename*= ${extended}; filename="backup.zip"`), 'backup.zip')
	})
	it('records provenance and decodes each source just once', () => {
		const parsed = parseContentDispositionFilename("attachment; filename=backup.zip; filename*=UTF-8''%252F%25E4%25B8%25AD.zip")!
		assert.equal(parsed.name, '%2F%E4%B8%AD.zip')
		assert.equal(parsed.source, 'filename*')
		assert.equal(parsed.encoding, 'utf-8')
		assert.equal(parsed.fallbackName, 'backup.zip')
		assert.equal(parseContentDisposition('attachment; filename="=?UTF-8?Q?=E4=B8=AD=E6=96=87.txt?="'), '中文.txt')
	})
	it('strictly handles supported declared East Asian encodings', () => {
		for (const [encoding, bytes, expected] of [
			['GB18030', '%D6%D0%CE%C4', '中文'], ['GBK', '%D6%D0%CE%C4', '中文'],
			['Big5', '%A4%A4%A4%E5', '中文'], ['Shift_JIS', '%93%FA%96%7B', '日本'],
			['EUC-KR', '%C7%D1%B1%DB', '한글'],
		]) assert.equal(parseContentDisposition(`attachment; filename*=${encoding}''${bytes}.zip`), `${expected}.zip`)
	})
})
