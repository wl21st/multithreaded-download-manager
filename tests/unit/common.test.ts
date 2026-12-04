import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import '../helpers/webext-env.js'
import {
	isValidProtocol,
	isValidProtocolURL,
	getURLMatchingKey,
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

		it('serializes HTTP(S) URLs without fragments while preserving query values and order', () => {
			assert.equal(getURLMatchingKey('https://EXAMPLE.com/a?first=1&second=2#one'),
				'https://example.com/a?first=1&second=2')
			assert.equal(getURLMatchingKey('https://example.com/a?second=2&first=1#two'),
				'https://example.com/a?second=2&first=1')
			assert.notEqual(
				getURLMatchingKey('https://example.com/a?first=1&second=2'),
				getURLMatchingKey('https://example.com/a?second=2&first=1'))
			assert.equal(getURLMatchingKey('about:blank'), undefined)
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
