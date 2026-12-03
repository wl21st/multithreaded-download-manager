import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv } from '../helpers/webext-env.js'
import { Deferred, CriticalSection, Timer } from '../../src/util/promise.js'
import {
	ExtendableError,
	AssertionError,
	assert as assertUtil,
	abortError,
	isError,
	isAbortError,
	ReportedError,
} from '../../src/util/error.js'
import { Logger } from '../../src/background/logger.js'
import { S, localSettings } from '../../src/background/settings.js'

describe('src/util/promise.ts', () => {
	it('Deferred resolves and rejects external promises', async () => {
		const d1 = new Deferred<number>()
		d1.resolve(42)
		assert.equal(await d1.promise, 42)

		const d2 = new Deferred<number>()
		d2.reject(new Error('boom'))
		await assert.rejects(d2.promise, { message: 'boom' })
	})

	it('CriticalSection serializes FIFO execution and recovers after errors', async () => {
		const cs = new CriticalSection()
		const order: string[] = []

		const p1 = cs.sync(async () => {
			order.push('1-start')
			await new Promise(r => setTimeout(r, 20))
			order.push('1-end')
			return 'one'
		})
		const p2 = cs.sync(async () => {
			order.push('2-fail')
			throw new Error('step-2-error')
		})
		const p3 = cs.sync(async () => {
			order.push('3-run')
			return 'three'
		})

		assert.equal(await p1, 'one')
		await assert.rejects(p2, { message: 'step-2-error' })
		assert.equal(await p3, 'three')
		assert.deepEqual(order, ['1-start', '1-end', '2-fail', '3-run'])
	})

	it('Timer supports start/stop, startOnce, and non-concurrent dispatch', async () => {
		let calls = 0
		const timer = new Timer(() => { calls++ }, 10)
		assert.equal(timer.isStarted, false)

		timer.start(15)
		assert.equal(timer.isStarted, true)
		await new Promise(r => setTimeout(r, 55))
		timer.stop()
		assert.equal(timer.isStarted, false)
		const countAfterStop = calls
		assert.ok(countAfterStop >= 2)

		await new Promise(r => setTimeout(r, 30))
		assert.equal(calls, countAfterStop)

		// startOnce fires once and clears isStarted before callback
		let onceStartedDuringCallback = true
		const onceTimer = new Timer(() => {
			onceStartedDuringCallback = onceTimer.isStarted
			calls++
		})
		onceTimer.startOnce(10)
		assert.equal(onceTimer.isStarted, true)
		await new Promise(r => setTimeout(r, 30))
		assert.equal(onceStartedDuringCallback, false)
		assert.equal(onceTimer.isStarted, false)
		assert.equal(calls, countAfterStop + 1)

		// Non-concurrent guard blocks overlapping ticks
		let active = 0
		let maxActive = 0
		let totalRuns = 0
		const slowTimer = new Timer(async () => {
			totalRuns++
			active++
			maxActive = Math.max(maxActive, active)
			await new Promise(r => setTimeout(r, 35))
			active--
		}, 10, false)
		slowTimer.start(10)
		await new Promise(r => setTimeout(r, 45))
		slowTimer.stop()
		await new Promise(r => setTimeout(r, 40))
		assert.equal(maxActive, 1)
		assert.ok(totalRuns >= 1)
	})
})

describe('src/util/error.ts', () => {
	it('ExtendableError and AssertionError preserve error subclass names', () => {
		class CustomErr extends ExtendableError { }
		const err = new CustomErr('details')
		assert.ok(err instanceof Error)
		assert.equal(err.name, 'CustomErr')
		assert.equal(err.message, 'details')

		assert.throws(() => assertUtil(false, 'bad value'), (e: unknown) => {
			return e instanceof AssertionError && e.name === 'AssertionError' && e.message === 'bad value'
		})
		assert.doesNotThrow(() => assertUtil(true, 'ok'))
	})

	it('isError and isAbortError distinguish error shapes accurately', () => {
		assert.equal(isError(new Error('x')), true)
		assert.equal(isError({ name: 'Foo', message: 'bar' }), true)
		assert.equal(isError({ name: 'Foo', message: 'bar', stack: 'trace' }), true)
		assert.equal(Boolean(isError(null)), false)
		assert.equal(isError('oops'), false)
		assert.equal(isError({ name: 'Foo', message: 123 }), false)

		const domAbort = abortError()
		assert.equal(Boolean(isAbortError(domAbort)), true)
		const fakeAbort = new Error('aborted')
		fakeAbort.name = 'AbortError'
		assert.equal(Boolean(isAbortError(fakeAbort)), false)
		assert.equal(Boolean(isAbortError(new DOMException('other', 'NotFoundError'))), false)
		assert.equal(Boolean(isAbortError(undefined)), false)
	})

	it('ReportedError formats fullMessage and converts errors idempotently', () => {
		const simple = new ReportedError('Failed')
		assert.equal(simple.fullMessage, 'Failed')

		const withStr = new ReportedError('Server error', 503)
		assert.equal(withStr.fullMessage, 'Server error: 503')

		const inner = new Error('ECONNRESET')
		const withErr = new ReportedError('Network error', inner)
		assert.equal(withErr.fullMessage, 'Network error: ECONNRESET')

		assert.equal(ReportedError.convert(withStr, 'Default'), withStr)
		const converted = ReportedError.convert(inner, 'Unknown')
		assert.ok(converted instanceof ReportedError)
		assert.equal(converted.message, 'Unknown')
		assert.equal(converted.detail, inner)
	})
})

describe('src/background/logger.ts', () => {
	afterEach(async () => {
		await webextEnv.setStorage({ logLevel: 'warning' })
	})

	it('filters by S.logLevel, formats stack/line, and clones extra payloads', async () => {
		await localSettings.initialization
		await webextEnv.setStorage({ logLevel: 'warning' })
		const logger = new Logger()

		logger.i('ignored info')
		logger.w('warn msg', { count: 1 })
		logger.e('err msg', new Error('inner fail'))

		assert.equal(logger.get(0).length, 2)
		const [wItem, eItem] = logger.get(0)
		assert.equal(wItem.level, 'warning')
		assert.equal(wItem.message, 'warn msg')
		assert.deepEqual(wItem.extra, { count: 1 })
		assert.ok(Array.isArray(wItem.stack))

		assert.equal(eItem.level, 'error')
		assert.deepEqual((eItem.extra as any).message, 'inner fail')
		assert.equal((eItem.extra as any).name, 'Error')
		assert.equal(logger.get(1).length, 1)

		await webextEnv.setStorage({ logLevel: 'info' })
		assert.equal(S.logLevel, 'info')
		logger.i('visible info')
		const iItem = logger.get(2)[0]
		assert.equal(iItem.level, 'info')
		assert.equal(iItem.stack, undefined)
	})
})
