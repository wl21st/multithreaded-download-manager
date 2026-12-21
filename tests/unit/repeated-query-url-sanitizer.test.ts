import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { RepeatedQueryUrlSanitizer } from '../../src/common/repeated-query-url-sanitizer.js'

describe('RepeatedQueryUrlSanitizer', () => {
	it('collapses repeated trailing ?-delimited query segments generically', () => {
		const warnings: string[] = []
		const sanitizer = new RepeatedQueryUrlSanitizer(message => warnings.push(message))

		const clickRes = sanitizer.sanitize('https://example.com/dl/1?click=1?click=1?click=1')
		assert.deepEqual(clickRes, {
			url: 'https://example.com/dl/1?click=1',
			changed: true,
			removedRepeats: 2,
		})

		const submitRes = sanitizer.sanitize('https://example.com/dl/1?submit=1?submit=1')
		assert.deepEqual(submitRes, {
			url: 'https://example.com/dl/1?submit=1',
			changed: true,
			removedRepeats: 1,
		})

		const customRes = sanitizer.sanitize('https://example.com/dl/1?token=abc?token=abc')
		assert.deepEqual(customRes, {
			url: 'https://example.com/dl/1?token=abc',
			changed: true,
			removedRepeats: 1,
		})

		assert.equal(warnings.length, 3)
		assert.match(warnings[0], /Collapsed 2 repeated query suffixes/)
		assert.match(warnings[1], /Collapsed 1 repeated query suffix\b/)
	})

	it('collapses only the repeated trailing segment after an existing query', () => {
		const warnings: string[] = []
		const sanitizer = new RepeatedQueryUrlSanitizer(message => warnings.push(message))

		const res = sanitizer.sanitize('https://example.com/dl/1?id=42?submit=1?submit=1')
		assert.deepEqual(res, {
			url: 'https://example.com/dl/1?id=42?submit=1',
			changed: true,
			removedRepeats: 1,
		})
		assert.equal(warnings.length, 1)
	})

	it('preserves hash fragments when collapsing repeated suffixes', () => {
		const warnings: string[] = []
		const sanitizer = new RepeatedQueryUrlSanitizer(message => warnings.push(message))

		const res = sanitizer.sanitize('https://example.com/dl/1?submit=1?submit=1#section-2')
		assert.deepEqual(res, {
			url: 'https://example.com/dl/1?submit=1#section-2',
			changed: true,
			removedRepeats: 1,
		})
		assert.equal(warnings.length, 1)
	})

	it('leaves distinct nested ? queries and standard & query parameters untouched', () => {
		const warnings: string[] = []
		const sanitizer = new RepeatedQueryUrlSanitizer(message => warnings.push(message))

		const nested = 'https://proxy.example/dl?next=https://cdn.example/f?a=1'
		assert.deepEqual(sanitizer.sanitize(nested), {
			url: nested,
			changed: false,
			removedRepeats: 0,
		})

		const ampersand = 'https://example.com/dl/1?tag=a&tag=a'
		assert.deepEqual(sanitizer.sanitize(ampersand), {
			url: ampersand,
			changed: false,
			removedRepeats: 0,
		})

		const emptyTrailing = 'https://example.com/dl/1??'
		assert.deepEqual(sanitizer.sanitize(emptyTrailing), {
			url: emptyTrailing,
			changed: false,
			removedRepeats: 0,
		})

		assert.equal(warnings.length, 0)
	})

	it('leaves non-HTTP(S) and unparseable URLs untouched', () => {
		const warnings: string[] = []
		const sanitizer = new RepeatedQueryUrlSanitizer(message => warnings.push(message))

		for (const raw of [
			'',
			'not a url',
			'ftp://example.com/file.zip?click=1?click=1',
			'data:text/plain,hello?click=1?click=1',
		]) {
			assert.deepEqual(sanitizer.sanitize(raw), {
				url: raw,
				changed: false,
				removedRepeats: 0,
			})
		}
		assert.equal(warnings.length, 0)
	})

	it('strips URL userinfo credentials from warning logs while sanitizing the URL', () => {
		const warnings: string[] = []
		const sanitizer = new RepeatedQueryUrlSanitizer(message => warnings.push(message))

		const res = sanitizer.sanitize('https://alice:super-secret@example.com/dl/1?click=1?click=1')
		assert.deepEqual(res, {
			url: 'https://alice:super-secret@example.com/dl/1?click=1',
			changed: true,
			removedRepeats: 1,
		})
		assert.equal(warnings.length, 1)
		assert.equal(warnings[0].includes('alice'), false)
		assert.equal(warnings[0].includes('super-secret'), false)
		assert.match(warnings[0], /https:\/\/example\.com\/dl\/1\?click=1\?click=1/)
		assert.match(warnings[0], /-> https:\/\/example\.com\/dl\/1\?click=1/)
	})

	it('trims surrounding whitespace before parsing and collapsing', () => {
		const warnings: string[] = []
		const sanitizer = new RepeatedQueryUrlSanitizer(message => warnings.push(message))

		const res = sanitizer.sanitize('  https://example.com/dl/1?submit=1?submit=1  ')
		assert.deepEqual(res, {
			url: 'https://example.com/dl/1?submit=1',
			changed: true,
			removedRepeats: 1,
		})
		assert.equal(warnings.length, 1)
	})
})
