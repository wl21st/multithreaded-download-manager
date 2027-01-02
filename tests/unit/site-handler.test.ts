import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import '../helpers/webext-env.js'
import { S } from '../../src/background/settings.js'
import { SiteHandlerInvoker } from '../../src/background/site-handler.js'

describe('src/background/site-handler.ts', () => {
	const originalUseSiteHandlers = S.useSiteHandlers
	const originalFetch = globalThis.fetch
	const originalSetTimeout = globalThis.setTimeout
	const originalClearTimeout = globalThis.clearTimeout

	afterEach(() => {
		;(S as any).useSiteHandlers = originalUseSiteHandlers
		globalThis.fetch = originalFetch
		globalThis.setTimeout = originalSetTimeout
		globalThis.clearTimeout = originalClearTimeout
	})

	it('clears the 10s abort timeout when the handler resolves', async () => {
		;(S as any).useSiteHandlers = true
		const fakeTimer = { id: 101 } as unknown as ReturnType<typeof setTimeout>
		const cleared: unknown[] = []
		let capturedDelay: number | undefined

		globalThis.setTimeout = ((_fn: () => void, ms?: number) => {
			capturedDelay = ms
			return fakeTimer
		}) as typeof setTimeout
		globalThis.clearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
			cleared.push(id)
		}) as typeof clearTimeout
		globalThis.fetch = (async () => ({
			ok: true,
			text: async () => '[null,"file",[null,null,"12345"]]',
		})) as unknown as typeof fetch

		const invoker = new SiteHandlerInvoker()
		const result = await invoker.invoke('https://doc-0a-1b-docs.googleusercontent.com/docs/securesc/abc')
		assert.deepEqual(result, { totalSize: 12345 })
		assert.equal(capturedDelay, 10000)
		assert.deepEqual(cleared, [fakeTimer])
	})

	it('clears the 10s abort timeout when the handler rejects', async () => {
		;(S as any).useSiteHandlers = true
		const fakeTimer = { id: 202 } as unknown as ReturnType<typeof setTimeout>
		const cleared: unknown[] = []

		globalThis.setTimeout = (() => fakeTimer) as unknown as typeof setTimeout
		globalThis.clearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
			cleared.push(id)
		}) as typeof clearTimeout
		globalThis.fetch = (async () => {
			throw new Error('network failed')
		}) as unknown as typeof fetch

		const invoker = new SiteHandlerInvoker()
		await assert.rejects(
			invoker.invoke('https://doc-0a-1b-docs.googleusercontent.com/docs/securesc/abc')!,
			/network failed/,
		)
		assert.deepEqual(cleared, [fakeTimer])
	})
})
