import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv } from '../helpers/webext-env.js'
import {
	CONNECTION_LOW_WATER_BYTES,
	MAX_CONNECTION_BUFFER_BYTES,
	StreamFilterConnection,
	StreamsConnection,
} from '../../src/background/connection.js'

async function waitUntil(predicate: () => boolean, timeoutMs = 2000) {
	const deadline = Date.now() + timeoutMs
	while (!predicate()) {
		if (Date.now() > deadline) {
			throw new Error('Timed out waiting for connection condition')
		}
		await new Promise(r => setTimeout(r, 10))
	}
}

describe('Connection bounded buffering & backpressure', () => {
	const origFetch = globalThis.fetch
	const origFilterResponseData = browser.webRequest.filterResponseData

	afterEach(() => {
		globalThis.fetch = origFetch
		;(browser.webRequest as any).filterResponseData = origFilterResponseData
		webextEnv.enableWebRequestFetchBridge(false)
	})

	it('StreamsConnection drains multi-chunk streams continuously when onDataAvailable is attached (<500ms)', async () => {
		const chunkCount = 32
		const chunkSize = 64 * 1024
		const totalBytes = chunkCount * chunkSize
		const expected = new Uint8Array(totalBytes)
		for (let i = 0; i < expected.length; i++) expected[i] = (i * 13) & 0xff

		let emitted = 0
		const stream = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (emitted >= chunkCount) {
					controller.close()
					return
				}
				const start = emitted * chunkSize
				controller.enqueue(expected.slice(start, start + chunkSize))
				emitted++
			},
		})

		let capturedRequestId = 'stream-fast-1'
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			if (input instanceof Request) {
				const requestHeaders = [...input.headers.entries()].map(([name, value]) => ({ name, value }))
				webextEnv.events.webRequestOnBeforeSendHeaders.dispatch({
					requestId: capturedRequestId,
					requestHeaders,
				})
			}
			const resp = new Response(stream, {
				status: 200,
				headers: {
					'Content-Length': String(totalBytes),
					'Accept-Ranges': 'bytes',
				},
			})
			Object.defineProperty(resp, 'url', { value: 'https://example.com/fast.bin' })
			return resp
		}) as typeof fetch

		let finished = false
		const conn = new StreamsConnection(
			new Request('https://example.com/fast.bin'),
			() => { finished = true }
		)
		const received: Uint8Array[] = []
		const startedAt = performance.now()
		conn.onDataAvailable = () => {
			for (;;) {
				const data = conn.read(256 * 1024)
				if (!data) {
					queueMicrotask(() => {
						webextEnv.events.webRequestOnCompleted.dispatch({ requestId: capturedRequestId })
					})
					break
				}
				if (!data.byteLength) break
				received.push(data)
			}
		}

		await conn.info
		await waitUntil(() => finished, 1000)
		const elapsedMs = performance.now() - startedAt
		assert.ok(elapsedMs < 500, `Expected continuous stream pump in <500ms without 1s timer stalls, got ${elapsedMs}ms`)

		const out = new Uint8Array(received.reduce((sum, a) => sum + a.byteLength, 0))
		let offset = 0
		for (const part of received) {
			out.set(part, offset)
			offset += part.byteLength
		}
		assert.deepEqual(out, expected)
	})

	it('StreamsConnection enforces 2 MiB pause / 1 MiB resume watermarks and external setPaused without losing bytes', async () => {
		const chunkSize = 128 * 1024
		const chunkCount = 64 // 8 MiB
		const totalBytes = chunkSize * chunkCount
		const expected = new Uint8Array(totalBytes)
		for (let i = 0; i < expected.length; i++) expected[i] = (i * 7 + 3) & 0xff

		let pulledChunks = 0
		const stream = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (pulledChunks >= chunkCount) {
					controller.close()
					return
				}
				const start = pulledChunks * chunkSize
				pulledChunks++
				controller.enqueue(expected.slice(start, start + chunkSize))
			},
		}, { highWaterMark: 1 })

		const reqId = 'stream-bp-1'
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			if (input instanceof Request) {
				const requestHeaders = [...input.headers.entries()].map(([name, value]) => ({ name, value }))
				webextEnv.events.webRequestOnBeforeSendHeaders.dispatch({ requestId: reqId, requestHeaders })
			}
			const resp = new Response(stream, {
				status: 200,
				headers: { 'Content-Length': String(totalBytes), 'Accept-Ranges': 'bytes' },
			})
			Object.defineProperty(resp, 'url', { value: 'https://example.com/bp.bin' })
			return resp
		}) as typeof fetch

		let finished = false
		const conn = new StreamsConnection(
			new Request('https://example.com/bp.bin'),
			() => { finished = true }
		)
		conn.onDataAvailable = () => {
			// Intentionally stalled consumer at first so buffer fills to cap
		}

		await conn.info
		await waitUntil(() => conn.bufferedBytes >= MAX_CONNECTION_BUFFER_BYTES)
		assert.equal(conn.isPaused, true)
		const pausedPullCount = pulledChunks
		assert.ok(pausedPullCount < chunkCount, 'Stream should pause well before pulling all 8 MiB')

		await new Promise(r => setTimeout(r, 30))
		assert.equal(pulledChunks, pausedPullCount, 'No extra chunks should be pulled while bufferPaused is active')

		// Drain down to low-water mark (<= 1 MiB) and verify automatic resume
		const received: Uint8Array[] = []
		while (conn.bufferedBytes > CONNECTION_LOW_WATER_BYTES) {
			const part = conn.read(256 * 1024)
			if (part && part.byteLength) received.push(part)
		}
		assert.equal(conn.isPaused, false)
		await waitUntil(() => pulledChunks > pausedPullCount)

		// Exercise external setPaused(true) / setPaused(false) after draining below low-water mark
		conn.setPaused(true)
		while (conn.bufferedBytes > 0) {
			const part = conn.read(256 * 1024)
			if (part && part.byteLength) received.push(part)
		}
		assert.equal(conn.isPaused, true)
		const externallyPausedAt = pulledChunks
		await new Promise(r => setTimeout(r, 25))
		assert.equal(pulledChunks, externallyPausedAt)

		conn.setPaused(false)
		assert.equal(conn.isPaused, false)

		// Drain remainder cleanly
		for (;;) {
			const part = conn.read(256 * 1024)
			if (part === undefined) break
			if (part.byteLength) {
				received.push(part)
			} else {
				await new Promise(r => setTimeout(r, 10))
			}
		}
		webextEnv.events.webRequestOnCompleted.dispatch({ requestId: reqId })
		await waitUntil(() => finished)

		const out = new Uint8Array(received.reduce((sum, a) => sum + a.byteLength, 0))
		let offset = 0
		for (const part of received) {
			out.set(part, offset)
			offset += part.byteLength
		}
		assert.deepEqual(out, expected)
	})

	it('StreamFilterConnection calls filter.suspend() at 2 MiB cap and filter.resume() at 1 MiB low-water without data loss', async () => {
		let suspendCalls = 0
		let resumeCalls = 0
		const fakeFilter: any = {
			status: 'transferringdata',
			ondata: null,
			onstop: null,
			onerror: null,
			suspend() {
				suspendCalls++
				fakeFilter.status = 'suspended'
			},
			resume() {
				resumeCalls++
				fakeFilter.status = 'transferringdata'
			},
			close() {
				fakeFilter.status = 'closed'
			},
			write() { },
			disconnect() { },
		}

		;(browser.webRequest as any).filterResponseData = () => fakeFilter

		const reqId = 'sf-bp-1'
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			if (input instanceof Request) {
				const requestHeaders = [...input.headers.entries()].map(([name, value]) => ({ name, value }))
				webextEnv.events.webRequestOnBeforeSendHeaders.dispatch({ requestId: reqId, requestHeaders })
			}
			const emptyStream = new ReadableStream<Uint8Array>({ start(c) { c.close() } })
			const resp = new Response(emptyStream, {
				status: 200,
				headers: { 'Content-Length': String(3 * 1024 * 1024), 'Accept-Ranges': 'bytes' },
			})
			Object.defineProperty(resp, 'url', { value: 'https://example.com/sf.bin' })
			return resp
		}) as typeof fetch

		let finished = false
		const conn = new StreamFilterConnection(
			new Request('https://example.com/sf.bin'),
			() => { finished = true }
		)
		await conn.info

		const chunkSize = 512 * 1024
		const totalChunks = 6 // 3 MiB
		const expected = new Uint8Array(chunkSize * totalChunks)
		for (let i = 0; i < expected.length; i++) expected[i] = (i * 11) & 0xff

		// Feed first 4 chunks = 2 MiB -> triggers filter.suspend()
		for (let i = 0; i < 4; i++) {
			fakeFilter.ondata({ data: expected.slice(i * chunkSize, (i + 1) * chunkSize).buffer })
		}
		assert.equal(conn.bufferedBytes, 2 * 1024 * 1024)
		assert.equal(conn.isPaused, true)
		assert.equal(suspendCalls, 1)
		assert.equal(resumeCalls, 0)

		// Drain down to <= 1 MiB -> triggers filter.resume()
		const received: Uint8Array[] = []
		while (conn.bufferedBytes > CONNECTION_LOW_WATER_BYTES) {
			const part = conn.read(256 * 1024)
			if (part && part.byteLength) received.push(part)
		}
		assert.equal(conn.isPaused, false)
		assert.equal(resumeCalls, 1)

		// Feed remaining 2 chunks and stop filter
		for (let i = 4; i < totalChunks; i++) {
			fakeFilter.ondata({ data: expected.slice(i * chunkSize, (i + 1) * chunkSize).buffer })
		}
		fakeFilter.onstop({})
		for (;;) {
			const part = conn.read(256 * 1024)
			if (part === undefined) break
			if (part.byteLength) received.push(part)
		}
		webextEnv.events.webRequestOnCompleted.dispatch({ requestId: reqId })
		await waitUntil(() => finished)

		const out = new Uint8Array(received.reduce((sum, a) => sum + a.byteLength, 0))
		let offset = 0
		for (const part of received) {
			out.set(part, offset)
			offset += part.byteLength
		}
		assert.deepEqual(out, expected)
	})
})
