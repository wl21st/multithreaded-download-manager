import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import '../helpers/webext-env.js'
import {
	isValidProtocol,
	isValidProtocolURL,
	getURLMatchingKey,
	getTaskURLMatchingKeys,
	toHyphenCase,
	formatSize,
	formatTimeSpan,
} from '../../src/common/common.js'
import { DownloadState, TaskData } from '../../src/common/task-data.js'

describe('src/common/common.ts', () => {
	describe('isValidProtocol & isValidProtocolURL', () => {
		it('accepts http and https protocols case-insensitively', () => {
			assert.equal(isValidProtocol('http:'), true)
			assert.equal(isValidProtocol('https:'), true)
			assert.equal(isValidProtocol('HTTP:'), true)
			assert.equal(isValidProtocol('HTTPS:'), true)
			assert.equal(isValidProtocol('ftp:'), false)
			assert.equal(isValidProtocol('file:'), false)
			assert.equal(isValidProtocol('moz-extension:'), false)
			assert.equal(isValidProtocol(''), false)
		})

		it('validates full URLs cleanly and rejects malformed or non-HTTP URLs', () => {
			assert.equal(isValidProtocolURL('http://example.com/file.zip'), true)
			assert.equal(isValidProtocolURL('https://example.com:8443/a/b?c=1'), true)
			assert.equal(isValidProtocolURL('HTTPS://EXAMPLE.COM/'), true)
			assert.equal(isValidProtocolURL('ftp://example.com/file.zip'), false)
			assert.equal(isValidProtocolURL('about:blank'), false)
			assert.equal(isValidProtocolURL('javascript:alert(1)'), false)
			assert.equal(isValidProtocolURL('not a url'), false)
			assert.equal(isValidProtocolURL(''), false)
			assert.equal(isValidProtocolURL(undefined), false)
		})

		it('normalizes HTTP(S) URL parts per RFC 3986 / WHATWG spec while preserving query values and order', () => {
			assert.equal(getURLMatchingKey('https://EXAMPLE.com/a?first=1&second=2#one'),
				'https://example.com/a?first=1&second=2')
			assert.equal(getURLMatchingKey('https://example.com/a?second=2&first=1#two'),
				'https://example.com/a?second=2&first=1')
			assert.notEqual(
				getURLMatchingKey('https://example.com/a?first=1&second=2'),
				getURLMatchingKey('https://example.com/a?second=2&first=1'))
			// Default ports stripped, non-default ports preserved
			assert.equal(
				getURLMatchingKey('HTTP://EXAMPLE.COM:80/file.zip'),
				getURLMatchingKey('http://example.com/file.zip'))
			assert.equal(
				getURLMatchingKey('HTTPS://EXAMPLE.COM:443/file.zip'),
				getURLMatchingKey('https://example.com/file.zip'))
			assert.notEqual(
				getURLMatchingKey('https://example.com:8443/file.zip'),
				getURLMatchingKey('https://example.com/file.zip'))
			// Distinct schemes stay distinct
			assert.notEqual(
				getURLMatchingKey('http://example.com/file.zip'),
				getURLMatchingKey('https://example.com/file.zip'))
			// Empty path and trailing empty query normalized
			assert.equal(
				getURLMatchingKey('https://example.com'),
				getURLMatchingKey('https://example.com/?#frag'))
			assert.equal(
				getURLMatchingKey('https://example.com/a?'),
				'https://example.com/a')
			assert.equal(
				getURLMatchingKey('https://example.com/a?k='),
				'https://example.com/a?k=')
			// Dot segments (including percent-encoded %2e) resolved
			assert.equal(
				getURLMatchingKey('https://example.com/a/b/../c/./file.zip'),
				'https://example.com/a/c/file.zip')
			assert.equal(
				getURLMatchingKey('https://example.com/a/%2e%2e/b/%2E/file.zip'),
				'https://example.com/b/file.zip')
			// Unreserved percent-encodings decoded; reserved/UTF-8 percent-encodings uppercased
			assert.equal(
				getURLMatchingKey('https://example.com/%7euser/my%2dfile%5f%41%31.zip?v=%7E1&p=%2f%3a'),
				'https://example.com/~user/my-file_A1.zip?v=~1&p=%2F%3A')
			assert.equal(
				getURLMatchingKey('https://example.com/%e6%96%87%e6%a1%a3.zip'),
				getURLMatchingKey('https://example.com/文档.zip'))
			// Whitespace trimmed; non-HTTP(S) rejected
			assert.equal(
				getURLMatchingKey('  https://example.com/a  '),
				'https://example.com/a')
			assert.equal(getURLMatchingKey('about:blank'), undefined)
		})

		it('collects distinct normalized keys for both submittedUrl and redirected url', () => {
			assert.deepEqual(
				getTaskURLMatchingKeys({
					submittedUrl: 'HTTPS://example.com:443/start#frag',
					url: 'https://cdn.example/final%2dfile.zip?',
				}),
				['https://example.com/start', 'https://cdn.example/final-file.zip'])
			assert.deepEqual(
				getTaskURLMatchingKeys({
					submittedUrl: 'https://EXAMPLE.com/same?a=1#one',
					url: 'https://example.com/same?a=1#two',
				}),
				['https://example.com/same?a=1'])
			assert.deepEqual(
				getTaskURLMatchingKeys({ submittedUrl: 'about:blank', url: 'https://example.com/ok.bin' }),
				['https://example.com/ok.bin'])
		})

		it('supports optional repeated-query normalization for matching keys (C1–C6)', () => {
			const S = 'https://a.com/dl?click=1'
			const D = `${S}?click=1`
			const T = `${S}?click=1?click=1`

			// C1: default preserves repeated suffixes
			assert.equal(getURLMatchingKey(D), D)

			// C2: normalized collapses D and T to S
			assert.equal(getURLMatchingKey(D, { normalizeRepeatedQuery: true }), S)
			assert.equal(getURLMatchingKey(T, { normalizeRepeatedQuery: true }), S)

			// C3: normalized combines with existing RFC 3986 / WHATWG normalization
			assert.equal(
				getURLMatchingKey('HTTPS://A.COM:443/dl?click=%31?click=%31#frag', { normalizeRepeatedQuery: true }),
				S,
			)
			assert.equal(
				getURLMatchingKey('HTTPS://A.COM:443/dl/%7Euser?click=1?click=1#frag', { normalizeRepeatedQuery: true }),
				'https://a.com/dl/~user?click=1',
			)

			// C4: non-identical, non-trailing, and ampersand repeats stay unchanged
			for (const url of [
				'https://a.com/dl?a?b?a',
				'https://a.com/dl?tag=a&tag=a',
				'https://a.com/dl?click=1?click=2',
			]) {
				assert.equal(getURLMatchingKey(url, { normalizeRepeatedQuery: true }), url)
			}

			// C5: distinct normalized submittedUrl and final url keys are deduped
			assert.deepEqual(
				getTaskURLMatchingKeys(
					{ submittedUrl: D, url: 'https://cdn.a.com/f?t=x?t=x' },
					{ normalizeRepeatedQuery: true },
				),
				[S, 'https://cdn.a.com/f?t=x'],
			)

			// C6: submittedUrl D and final url S collapse to a single key
			assert.deepEqual(
				getTaskURLMatchingKeys(
					{ submittedUrl: D, url: S },
					{ normalizeRepeatedQuery: true },
				),
				[S],
			)
		})
	})

	describe('toHyphenCase', () => {
		it('converts camelCase boundaries to hyphen-case', () => {
			assert.equal(toHyphenCase('backgroundColor'), 'background-color')
			assert.equal(toHyphenCase('minChunkSize'), 'min-chunk-size')
			assert.equal(toHyphenCase('aB'), 'a-b')
			assert.equal(toHyphenCase('already-hyphen'), 'already-hyphen')
			assert.equal(toHyphenCase('HTMLParser'), 'HTMLParser')
		})
	})

	describe('formatSize', () => {
		it('formats zero, bytes, IEC units, valueCap rollover, and negatives', () => {
			assert.equal(formatSize(0), '0 ')
			assert.equal(formatSize(512), '512.0 ')
			assert.equal(formatSize(999), '999.0 ')
			// valueCap defaults to 1000, rolling 1000..1023 bytes up to K
			assert.equal(formatSize(1000), '1.0 K')
			assert.equal(formatSize(1024), '1.0 K')
			assert.equal(formatSize(1536), '1.5 K')
			assert.equal(formatSize(1024 * 1024), '1.0 M')
			assert.equal(formatSize(1024 ** 3), '1.0 G')
			assert.equal(formatSize(-2048), '-2.0 K')
			assert.equal(formatSize(1500, { base: 1000, valueCap: 1000, separator: '' }), '1.5K')
			assert.equal(formatSize(1024 ** 8), '1048576.0 E')
		})
	})

	describe('formatTimeSpan', () => {
		it('formats seconds, minutes, hours, ceiling rounding, and >10000h cap', () => {
			assert.equal(formatTimeSpan(0), '0:00')
			assert.equal(formatTimeSpan(5.1), '0:06')
			assert.equal(formatTimeSpan(59), '0:59')
			assert.equal(formatTimeSpan(60), '1:00')
			assert.equal(formatTimeSpan(3599), '59:59')
			assert.equal(formatTimeSpan(3600), '1:00:00')
			assert.equal(formatTimeSpan(3661), '1:01:01')
			assert.equal(formatTimeSpan(10000 * 3600), '>10000h')
		})
	})
})

describe('src/common/task-data.ts', () => {
	describe('DownloadState predicates', () => {
		const allStates: DownloadState[] = [
			'downloading', 'saving', 'paused', 'completed', 'failed', 'queued',
		]

		it('isProgressing matches downloading, saving, and queued', () => {
			assert.deepEqual(
				allStates.filter(s => DownloadState.isProgressing(s)),
				['downloading', 'saving', 'queued']
			)
		})

		it('canPause matches downloading and queued', () => {
			assert.deepEqual(
				allStates.filter(s => DownloadState.canPause(s)),
				['downloading', 'queued']
			)
		})

		it('canStart matches paused, failed, and queued', () => {
			assert.deepEqual(
				allStates.filter(s => DownloadState.canStart(s)),
				['paused', 'failed', 'queued']
			)
		})

		it('areChunksFinished matches saving and completed', () => {
			assert.deepEqual(
				allStates.filter(s => DownloadState.areChunksFinished(s)),
				['saving', 'completed']
			)
		})
	})

	describe('TaskData helpers', () => {
		it('isEditable checks MultithreadedTask and unfinished chunks', () => {
			const base = TaskData.default()
			assert.equal(TaskData.isEditable({ ...base, state: 'downloading' }), true)
			assert.equal(TaskData.isEditable({ ...base, state: 'paused' }), true)
			assert.equal(TaskData.isEditable({ ...base, state: 'failed' }), true)
			assert.equal(TaskData.isEditable({ ...base, state: 'queued' }), true)
			assert.equal(TaskData.isEditable({ ...base, state: 'saving' }), false)
			assert.equal(TaskData.isEditable({ ...base, state: 'completed' }), false)
			assert.equal(TaskData.isEditable({ ...base, type: 'OtherTask', state: 'paused' }), false)
		})

		it('default() returns expected initial task fields', () => {
			const data = TaskData.default()
			assert.equal(data.type, 'MultithreadedTask')
			assert.equal(data.state, 'downloading')
			assert.equal(data.inum, 1)
			assert.equal(data.url, 'about:blank')
			assert.equal(data.filenameTemplate, '')
			assert.ok(data.creationDate instanceof Date)
		})
	})
})
