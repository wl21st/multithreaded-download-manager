import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import '../helpers/webext-env.js'
import { Settings } from '../../src/common/settings.js'
import {
	DEFAULT_SIMULTANEOUS_TASKS,
	extractHostnameFromUrl,
	normalizeHostnameRule,
	parsePositiveLimitInput,
	parseQueueLimitsOnStartup,
	resolveEffectiveHostLimit,
	validateHostLimitRules,
	validatePositiveLimit,
	validateQueueLimitsUpdate,
} from '../../src/common/queue-limits.js'

describe('src/common/queue-limits.ts', () => {
	it('defaults simultaneousTasks to 10 in Settings and resolves missing or blank saved values to 10', () => {
		const settings = new Settings()
		assert.equal(settings.simultaneousTasks, 10)
		assert.deepEqual(settings.hostDownloadLimits, [])
		assert.equal(DEFAULT_SIMULTANEOUS_TASKS, 10)

		assert.equal(parseQueueLimitsOnStartup(undefined, undefined).globalLimit, 10)
		assert.equal(parseQueueLimitsOnStartup('', undefined).globalLimit, 10)
		assert.equal(parseQueueLimitsOnStartup('   ', undefined).globalLimit, 10)
		assert.equal(parseQueueLimitsOnStartup(null, null).globalLimit, 10)
	})

	it('preserves valid saved simultaneousTasks on upgrade and falls back to 10 on corrupt startup values', () => {
		const upgraded = parseQueueLimitsOnStartup(4, [{ host: 'FILES.Example.com.', limit: 2 }])
		assert.equal(upgraded.globalLimit, 4)
		assert.equal(upgraded.hostLimits.get('files.example.com'), 2)
		assert.equal(resolveEffectiveHostLimit(upgraded, 'files.example.com'), 2)
		assert.equal(resolveEffectiveHostLimit(upgraded, 'other.example.com'), 4)

		assert.equal(parseQueueLimitsOnStartup('6', undefined).globalLimit, 6)
		assert.equal(parseQueueLimitsOnStartup(0, undefined).globalLimit, 10)
		assert.equal(parseQueueLimitsOnStartup(-3, undefined).globalLimit, 10)
		assert.equal(parseQueueLimitsOnStartup(1.5, undefined).globalLimit, 10)
		assert.equal(parseQueueLimitsOnStartup('abc', undefined).globalLimit, 10)
	})

	it('rejects nonpositive, noninteger, and unsafe limits', () => {
		for (const bad of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '', '0', '-2', '1.5', '1e2', 'abc', null, undefined]) {
			assert.equal(validatePositiveLimit(bad).ok, false, `Expected validatePositiveLimit(${String(bad)}) to fail`)
		}
		for (const badInput of ['0', '-1', '1.5', '', '  ', '2px', '1e2', 0, -5, 2.5, Number.MAX_SAFE_INTEGER + 1]) {
			assert.equal(parsePositiveLimitInput(badInput).ok, false, `Expected parsePositiveLimitInput(${String(badInput)}) to fail`)
		}
		assert.deepEqual(parsePositiveLimitInput(' 12 '), { ok: true, value: 12 })
		assert.deepEqual(validatePositiveLimit(1), { ok: true, value: 1 })
	})

	it('normalizes exact hostnames and rejects malformed or non-host rule inputs', () => {
		assert.deepEqual(normalizeHostnameRule('FILES.Example.COM'), { ok: true, value: 'files.example.com' })
		assert.deepEqual(normalizeHostnameRule('files.example.com.'), { ok: true, value: 'files.example.com' })
		assert.deepEqual(normalizeHostnameRule('例え.jp.'), { ok: true, value: 'xn--r8jz45g.jp' })
		assert.deepEqual(normalizeHostnameRule('XN--R8JZ45G.JP'), { ok: true, value: 'xn--r8jz45g.jp' })
		assert.deepEqual(normalizeHostnameRule('[::1]'), { ok: true, value: '[::1]' })

		for (const bad of [
			'',
			'   ',
			'.',
			'..',
			'.example.com',
			'example..com',
			'https://example.com',
			'http://example.com/file',
			'example.com:8080',
			'example.com/path',
			'example.com?a=1',
			'example.com#hash',
			'user@example.com',
			'*.example.com',
			'bad host.com',
			'example.com:',
		]) {
			const res = normalizeHostnameRule(bad)
			assert.equal(res.ok, false, `Expected hostname "${bad}" to be rejected`)
		}
	})

	it('rejects duplicate normalized hostnames across case, trailing-dot, and IDN variants', () => {
		const dupCase = validateHostLimitRules([
			{ host: 'Files.Example.com', limit: 2 },
			{ host: 'files.example.com', limit: 3 },
		])
		assert.deepEqual(dupCase, { ok: false, reason: 'duplicate-hostname', host: 'files.example.com' })

		const dupDot = validateHostLimitRules([
			{ host: 'files.example.com.', limit: 2 },
			{ host: 'files.example.com', limit: 3 },
		])
		assert.deepEqual(dupDot, { ok: false, reason: 'duplicate-hostname', host: 'files.example.com' })

		const dupIdn = validateHostLimitRules([
			{ host: '例え.jp', limit: 2 },
			{ host: 'XN--R8JZ45G.JP.', limit: 4 },
		])
		assert.deepEqual(dupIdn, { ok: false, reason: 'duplicate-hostname', host: 'xn--r8jz45g.jp' })
	})

	it('groups submitted URLs by exact normalized hostname across scheme, port, trailing-dot, IDN, and subdomain variants', () => {
		assert.equal(extractHostnameFromUrl('https://FILES.example.com:8443/a'), 'files.example.com')
		assert.equal(extractHostnameFromUrl('http://files.example.com/b'), 'files.example.com')
		assert.equal(extractHostnameFromUrl('https://files.example.com./c'), 'files.example.com')
		assert.equal(extractHostnameFromUrl('https://cdn.files.example.com/c'), 'cdn.files.example.com')
		assert.notEqual(
			extractHostnameFromUrl('https://files.example.com/a'),
			extractHostnameFromUrl('https://cdn.files.example.com/c'),
		)
		assert.equal(extractHostnameFromUrl('https://例え.jp:8443/path'), 'xn--r8jz45g.jp')
		assert.equal(extractHostnameFromUrl('https://xn--r8jz45g.jp/other'), 'xn--r8jz45g.jp')
		assert.equal(extractHostnameFromUrl('about:blank'), undefined)
		assert.equal(extractHostnameFromUrl('not-a-url'), undefined)
	})

	it('retains previous valid snapshot when a live settings update is invalid', () => {
		const current = parseQueueLimitsOnStartup(5, [{ host: 'files.example.com', limit: 2 }])

		assert.equal(validateQueueLimitsUpdate(current, {
			hasGlobal: true,
			rawGlobal: 0,
			hasHostRules: false,
		}), null)

		assert.equal(validateQueueLimitsUpdate(current, {
			hasGlobal: true,
			rawGlobal: '',
			hasHostRules: false,
		}), null)

		assert.equal(validateQueueLimitsUpdate(current, {
			hasGlobal: false,
			hasHostRules: true,
			rawHostRules: [{ host: 'bad:8080', limit: 2 }],
		}), null)

		assert.equal(validateQueueLimitsUpdate(current, {
			hasGlobal: true,
			rawGlobal: 8,
			hasHostRules: true,
			rawHostRules: [{ host: 'a.com', limit: 1 }, { host: 'A.COM.', limit: 2 }],
		}), null)

		const valid = validateQueueLimitsUpdate(current, {
			hasGlobal: true,
			rawGlobal: 8,
			hasHostRules: true,
			rawHostRules: [{ host: 'CDN.Example.com.', limit: 3 }],
		})
		assert.ok(valid)
		assert.equal(valid.globalLimit, 8)
		assert.equal(valid.hostLimits.get('cdn.example.com'), 3)
		assert.equal(valid.hostLimits.has('files.example.com'), false)
	})
})
