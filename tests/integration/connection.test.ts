import { describe, it, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv } from '../helpers/webext-env.js'
import { RangeServer, makeTestPayload } from '../helpers/range-server.js'
import { Connection, StreamsConnection } from '../../src/background/connection.js'
import { ReportedError, isAbortError } from '../../src/util/error.js'

async function readAllFromConnection(conn: Connection): Promise<Uint8Array> {
	const chunks: Uint8Array[] = []
	for (; ;) {
		await conn.prepare()
		const data = conn.read()
		if (data === undefined) break
		if (data.byteLength > 0) chunks.push(data)
	}
	const total = chunks.reduce((acc, c) => acc + c.byteLength, 0)
	const out = new Uint8Array(total)
	let offset = 0
	for (const c of chunks) {
		out.set(c, offset)
		offset += c.byteLength
	}
	return out
}

describe('Connection / StreamsConnection integration', () => {
	const server = new RangeServer()

	before(async () => {
		await server.start()
	})

	after(async () => {
		await server.close()
	})

	beforeEach(() => {
		server.clearRoutes()
	})

	it('reads full 200 OK stream and parses Content-Length, Accept-Ranges, and Content-Disposition', async () => {
		const payload = makeTestPayload(2048)
		server.setRoute('/full.bin', {
			data: payload,
			acceptRanges: true,
			contentDisposition: `attachment; filename="fallback.bin"; filename*=UTF-8''hello%20world.bin`,
			chunkSize: 512,
		})

		let finished = false
		const conn = new StreamsConnection(
			new Request(server.url('/full.bin')),
			() => { finished = true },
			{ expectedSize: 2048, requestSubstituteFilename: true }
		)
		const info = await conn.info
		assert.ok(info)
		assert.equal(info.totalSize, 2048)
		assert.equal(info.acceptRanges, true)
		assert.equal(info.substituteFilename, 'hello world.bin')
		assert.equal(info.finalURL, server.url('/full.bin'))

		const received = await readAllFromConnection(conn)
		assert.deepEqual(received, payload)
		assert.equal(conn.error, undefined)
		assert.equal(finished, false) // onFinish runs on webRequest stop event
	})

	it('reads a bounded 206 response without a Content-Length header', async () => {
		const payload = makeTestPayload(4096)
		server.setRoute('/range.bin', {
			data: payload,
			acceptRanges: true,
			chunkSize: 256,
			omitContentLength: true,
		})

		const conn = new StreamsConnection(
			new Request(server.url('/range.bin'), {
				headers: { Range: 'bytes=1000-1999' },
			}),
			() => { },
			{ expectedRange: { start: 1000, end: 1999, totalSize: payload.length } }
		)
		const info = await conn.info
		assert.ok(info)
		assert.equal(info.totalSize, 1000)
		assert.equal(info.acceptRanges, true)

		const received = await readAllFromConnection(conn)
		assert.deepEqual(received, payload.subarray(1000, 2000))
		assert.equal(server.requests[0].headers.range, 'bytes=1000-1999')
	})

	it('rejects a partial response whose offsets differ from the request', async () => {
		server.setRoute('/wrong-range.bin', {
			onRequest(_req, res) {
				res.writeHead(206, { 'Content-Range': 'bytes 1001-2000/4096', 'Content-Length': 1000 })
				res.end(makeTestPayload(1000))
				return true
			},
		})

		const conn = new StreamsConnection(
			new Request(server.url('/wrong-range.bin'), { headers: { Range: 'bytes=1000-1999' } }),
			() => { },
			{ expectedRange: { start: 1000, end: 1999, totalSize: 4096 } }
		)
		assert.equal(await conn.info, undefined)
		assert.ok(conn.error)
		assert.equal(Connection.isFatal(conn.error), true)
		assert.equal(conn.bufferedBytes, 0)
	})

	it('treats expectedSize mismatch as a fatal ReportedError', async () => {
		const payload = makeTestPayload(1024)
		server.setRoute('/mismatch.bin', {
			data: payload,
			overrideContentLength: 512,
		})

		const conn = new StreamsConnection(
			new Request(server.url('/mismatch.bin')),
			() => { },
			{ expectedSize: 1024 }
		)
		const info = await conn.info
		assert.equal(info, undefined)
		assert.ok(conn.error instanceof ReportedError)
		assert.equal(Connection.isFatal(conn.error), true)
	})

	it('treats HTTP 404 and 500 responses as fatal server errors', async () => {
		server.setRoute('/missing', { statusCode: 404 })
		server.setRoute('/boom', { statusCode: 500 })

		const conn404 = new StreamsConnection(new Request(server.url('/missing')), () => { })
		assert.equal(await conn404.info, undefined)
		assert.ok(conn404.error instanceof ReportedError)
		assert.equal(conn404.error.detail, 404)
		assert.equal(Connection.isFatal(conn404.error), true)

		const conn500 = new StreamsConnection(new Request(server.url('/boom')), () => { })
		assert.equal(await conn500.info, undefined)
		assert.ok(conn500.error instanceof ReportedError)
		assert.equal(conn500.error.detail, 500)
		assert.equal(Connection.isFatal(conn500.error), true)
	})

	it('strips internal tracking headers in onBeforeSendHeaders and settles onStopped via webRequest events', async () => {
		const payload = makeTestPayload(256)
		server.setRoute('/hooks.bin', { data: payload })

		let finishCalls = 0
		const req = new Request(server.url('/hooks.bin'), { referrer: 'https://ref.example.org/page' })
		const conn = new StreamsConnection(req, () => { finishCalls++ })

		// Inspect the internal tracking header placed on Request before fetch resolves
		const trackingEntry = [...req.headers.entries()].find(([k]) =>
			k.startsWith('x-multithreaded-download-manager-'))
		assert.ok(trackingEntry)

		const [hookResult] = webextEnv.events.webRequestOnBeforeSendHeaders.dispatch({
			requestId: 'wr-req-1',
			requestHeaders: [
				{ name: trackingEntry[0], value: trackingEntry[1] },
				{ name: 'Accept-Encoding', value: 'gzip' },
				{ name: 'Origin', value: 'moz-extension://x' },
				{ name: 'Referer', value: 'moz-extension://x/bg.html' },
				{ name: 'User-Agent', value: 'TestAgent' },
			],
		}) as [{ requestHeaders?: { name: string; value: string }[] }]

		assert.ok(hookResult?.requestHeaders)
		assert.equal(hookResult.requestHeaders!.some(h => h.name === trackingEntry[0]), false)
		assert.equal(hookResult.requestHeaders!.some(h => h.name === 'Accept-Encoding'), false)
		assert.equal(hookResult.requestHeaders!.some(h => h.name === 'Origin'), false)
		assert.deepEqual(
			hookResult.requestHeaders!.find(h => h.name === 'Referer'),
			{ name: 'Referer', value: 'https://ref.example.org/page' }
		)

		await conn.info
		await readAllFromConnection(conn)

		// Dispatch onCompleted -> triggers onStopped -> calls onFinish
		webextEnv.events.webRequestOnCompleted.dispatch({ requestId: 'wr-req-1' })
		await new Promise(r => setTimeout(r, 10))
		assert.equal(finishCalls, 1)
		assert.equal(conn.error, undefined)

		// Verify abort + onErrorOccurred path on a slow connection
		server.setRoute('/slow.bin', {
			data: makeTestPayload(1024 * 64),
			chunkSize: 512,
			chunkDelayMs: 50,
		})
		let abortedFinish = 0
		const req2 = new Request(server.url('/slow.bin'))
		const conn2 = new StreamsConnection(req2, () => { abortedFinish++ })
		const tracking2 = [...req2.headers.entries()].find(([k]) =>
			k.startsWith('x-multithreaded-download-manager-'))!
		webextEnv.events.webRequestOnBeforeSendHeaders.dispatch({
			requestId: 'wr-req-2',
			requestHeaders: [{ name: tracking2[0], value: tracking2[1] }],
		})
		await conn2.info
		conn2.abort()
		webextEnv.events.webRequestOnErrorOccurred.dispatch({
			requestId: 'wr-req-2',
			error: 'NS_BINDING_ABORTED',
		})
		await new Promise(r => setTimeout(r, 10))
		assert.equal(abortedFinish, 1)
		assert.equal(Boolean(isAbortError(conn2.error)), true)
	})
})
