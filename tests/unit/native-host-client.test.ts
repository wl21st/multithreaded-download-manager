import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv, MockWebExtEvent, MockNativePort } from '../helpers/webext-env.js'
import { MAX_WRITE_CHUNK_BYTES, NativeHostClient, NativeHostError, isNativeHostError, PROTOCOL_VERSION, uint8ArrayToBase64 } from '../../src/background/native-host-client.js'

function makeFakePort(onPost: (msg: any, port: MockNativePort) => void): MockNativePort {
	const onMessage = new MockWebExtEvent<(msg: any) => void>()
	const onDisconnect = new MockWebExtEvent<(port: MockNativePort) => void>()
	const port: MockNativePort = {
		name: 'multithreaded_download_manager_host',
		onMessage,
		onDisconnect,
		postMessage(msg: any) {
			onPost(msg, port)
		},
		disconnect() {
			onDisconnect.dispatch(port)
		},
	}
	return port
}

describe('NativeHostClient', () => {
	afterEach(async () => {
		webextEnv.setConnectNativeHandler(undefined)
		webextEnv.enableRealNativeHostBridge(false)
		await webextEnv.closeRealNativeHosts()
	})

	it('encodes the browser fallback for offset views and all Base64 padding lengths', () => {
		const bytes = Uint8Array.from({ length: MAX_WRITE_CHUNK_BYTES + 1 }, (_, i) => (i * 31 + 157) & 255)
		for (const length of [0, 1, 2, 3, MAX_WRITE_CHUNK_BYTES - 2, MAX_WRITE_CHUNK_BYTES - 1, MAX_WRITE_CHUNK_BYTES]) {
			const view = bytes.subarray(1, 1 + length)
			Object.defineProperty(view, 'toBase64', { value: undefined })
			assert.equal(uint8ArrayToBase64(view), Buffer.from(view).toString('base64'))
		}
	})

	it('honors the installed helper frame limit and falls back after reconnecting to a legacy helper', async () => {
		const client = new NativeHostClient()
		const writes: number[] = []
		let advertisedLimit: number | undefined = MAX_WRITE_CHUNK_BYTES
		webextEnv.setConnectNativeHandler(() => makeFakePort((msg, port) => {
			let result: object
			if (msg.command === 'openTask') {
				result = advertisedLimit === undefined ? {} : { maxWriteChunkBytes: advertisedLimit }
			} else {
				const bytesWritten = Buffer.from(msg.params.dataBase64, 'base64').length
				writes.push(bytesWritten)
				result = { bytesWritten }
			}
			port.onMessage.dispatch({ protocolVersion: PROTOCOL_VERSION, reqId: msg.reqId, ok: true, result })
		}))
		const taskUuid = 'test-task'
		const open = () => client.openTask({ taskUuid, rootPath: '/tmp', isResume: false })
		const write = (size: number) => client.writeChunk({ taskUuid, offset: 0, data: new Uint8Array(size) })
		try {
			await open()
			await write(MAX_WRITE_CHUNK_BYTES)
			client.disconnect()
			advertisedLimit = undefined
			await open()
			await assert.rejects(write(256 * 1024 + 1), (err: any) => isNativeHostError(err, 'INVALID_REQUEST'))
			await write(256 * 1024)
			assert.deepEqual(writes, [MAX_WRITE_CHUNK_BYTES, 256 * 1024])
		} finally {
			client.disconnect()
		}
	})

	it('correlates concurrent requests and reconstructs typed NativeHostError', async () => {
		const client = new NativeHostClient()
		webextEnv.setConnectNativeHandler(() =>
			makeFakePort((msg, port) => {
				if (msg.command === 'ping') {
					setTimeout(() => {
						port.onMessage.dispatch({
							protocolVersion: PROTOCOL_VERSION,
							reqId: msg.reqId,
							ok: true,
							result: { protocolVersion: 1, platform: 'linux', nodeVersion: 'v22.0.0', pid: 10 },
						})
					}, 15)
				} else if (msg.command === 'validateDestination') {
					queueMicrotask(() => {
						port.onMessage.dispatch({
							protocolVersion: PROTOCOL_VERSION,
							reqId: msg.reqId,
							ok: false,
							error: { code: 'VOLUME_UNAVAILABLE', message: 'Drive unmounted' },
						})
					})
				}
			})
		)

		const [pingRes] = await Promise.all([
			client.ping(),
			assert.rejects(
				client.validateDestination({ destinationMode: 'explicitFolder', destinationPath: '/Volumes/USB' }),
				(err: any) => isNativeHostError(err, 'VOLUME_UNAVAILABLE') && err.message === 'Drive unmounted'
			),
		])
		assert.equal(pingRes.pid, 10)
		client.disconnect()
	})

	it('rejects all pending requests and notifies disconnect listeners on port disconnect or missing helper', async () => {
		// 1. Default missing native host
		const missingClient = new NativeHostClient()
		await assert.rejects(
			missingClient.ping(),
			(err: any) => isNativeHostError(err, 'HELPER_UNAVAILABLE')
		)

		// 2. Sudden disconnect mid-flight
		const client = new NativeHostClient()
		const disconnects: NativeHostError[] = []
		client.onDisconnect.listen(e => disconnects.push(e))

		let capturedPort!: MockNativePort
		webextEnv.setConnectNativeHandler(() => {
			capturedPort = makeFakePort(() => {})
			return capturedPort
		})

		const inflight = client.ping()
		capturedPort.error = { message: 'Process crashed' }
		capturedPort.onDisconnect.dispatch(capturedPort)

		await assert.rejects(inflight, (err: any) => isNativeHostError(err, 'HELPER_DISCONNECTED'))
		assert.equal(disconnects.length, 1)
		assert.equal(disconnects[0].code, 'HELPER_DISCONNECTED')
	})

	it('talks to the real native-host/host.mjs process over mock browser.runtime.connectNative', async () => {
		webextEnv.enableRealNativeHostBridge(true)
		const client = new NativeHostClient()
		try {
			const res = await client.ping()
			assert.equal(res.protocolVersion, PROTOCOL_VERSION)
			assert.equal(typeof res.pid, 'number')
		} finally {
			client.disconnect()
		}
	})
})
