import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
	RepeatedQueryUrlSanitizer,
	collapseRepeatedQuerySuffixes,
} from '../../src/common/repeated-query-url-sanitizer.js'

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

	it('collapseRepeatedQuerySuffixes matches sanitize() without invoking logger (U1–U3)', () => {
		const warnings: string[] = []
		const origWarn = console.warn
		console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')) }
		try {
			const sanitizer = new RepeatedQueryUrlSanitizer(message => warnings.push(message))
			// U1: repeated trailing segments and hash fragments
			for (const input of [
				'https://a.com/dl?click=1?click=1',
				'https://a.com/dl?click=1?click=1?click=1',
				'https://a.com/dl?id=42?submit=1?submit=1',
				'https://a.com/dl?click=1?click=1#frag',
			]) {
				const pure = collapseRepeatedQuerySuffixes(input)
				const logged = sanitizer.sanitize(input)
				assert.deepEqual(pure, logged)
				assert.equal(pure.changed, true)
			}
			// Clear warnings from sanitizer calls, then verify pure helper never logs
			warnings.length = 0
			assert.deepEqual(collapseRepeatedQuerySuffixes('https://a.com/dl?click=1?click=1'), {
				url: 'https://a.com/dl?click=1',
				changed: true,
				removedRepeats: 1,
			})
			assert.equal(warnings.length, 0)

			// U2: non-identical, non-trailing, ampersand, and nested queries unchanged
			for (const input of [
				'https://a.com/dl?a?b?a',
				'https://a.com/dl?click=1?click=2',
				'https://a.com/dl?tag=a&tag=a',
				'https://a.com/dl?next=https://x/f?a=1',
			]) {
				assert.deepEqual(collapseRepeatedQuerySuffixes(input), {
					url: input,
					changed: false,
					removedRepeats: 0,
				})
			}

			// U3: non-HTTP(S), unparseable, and whitespace-padded URLs match sanitize()
			for (const input of [
				'ftp://example.com/file.zip?click=1?click=1',
				'data:text/plain,hello?click=1?click=1',
				'not a url',
				'  https://a.com/dl?click=1?click=1  ',
			]) {
				const pure = collapseRepeatedQuerySuffixes(input)
				warnings.length = 0
				assert.deepEqual(pure, sanitizer.sanitize(input))
			}
		} finally {
			console.warn = origWarn
		}
	})
})
