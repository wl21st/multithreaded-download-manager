import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv, MockWebExtEvent, MockNativePort } from '../helpers/webext-env.js'
import { NativeHostClient, PROTOCOL_VERSION, isNativeHostError } from '../../src/background/native-host-client.js'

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

function reply(port: MockNativePort, reqId: string, result: object) {
	port.onMessage.dispatch({ protocolVersion: PROTOCOL_VERSION, reqId, ok: true, result })
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

describe('NativeHostClient request bounds', () => {
	it('rejects a quick request with HELPER_TIMEOUT when the helper never answers', { timeout: 2000 }, async () => {
		const client = new NativeHostClient({ quickMs: 50, longMs: 500 })
		webextEnv.setConnectNativeHandler(() => makeFakePort(() => { }))

		await assert.rejects(
			client.openTask({ taskUuid: 'timeout-open', rootPath: '/tmp', isResume: false }),
			(err: unknown) => isNativeHostError(err, 'HELPER_TIMEOUT'),
		)
	})

	it('tears down the connection after a timeout and fails the other pending requests', { timeout: 2000 }, async () => {
		const client = new NativeHostClient({ quickMs: 50, longMs: 500 })
		let disconnected = false
		webextEnv.setConnectNativeHandler(() => {
			const port = makeFakePort(() => { })
			const disconnect = port.disconnect
			port.disconnect = () => {
				disconnected = true
				disconnect()
			}
			return port
		})

		const first = client.ping()
		const second = client.resolveSystemDownloads()
		const settle = (p: Promise<unknown>) => p.then(() => null, (reason: unknown) => reason)
		const [a, b] = await Promise.all([settle(first), settle(second)])

		assert.equal(isNativeHostError(a, 'HELPER_TIMEOUT'), true)
		assert.equal(isNativeHostError(b, 'HELPER_DISCONNECTED'), true)
		assert.equal(disconnected, true)
	})

	it('leaves the folder picker unbounded while the user is choosing', { timeout: 2000 }, async () => {
		const client = new NativeHostClient({ quickMs: 20, longMs: 20 })
		let answer: (() => void) | undefined
		webextEnv.setConnectNativeHandler(() => makeFakePort((msg, port) => {
			answer = () => reply(port, msg.reqId, { path: '/picked' })
		}))

		const picked = client.pickFolder()
		await sleep(100)
		answer!()

		assert.deepEqual(await picked, { path: '/picked' })
	})

	it('gives verifyChecksum the long bound instead of the quick one', { timeout: 2000 }, async () => {
		const client = new NativeHostClient({ quickMs: 20, longMs: 300 })
		webextEnv.setConnectNativeHandler(() => makeFakePort((msg, port) => {
			setTimeout(() => reply(port, msg.reqId, { hex: 'abc', verified: true }), 100)
		}))

		const result = await client.verifyChecksum({ taskUuid: 'long-check', algorithm: 'sha256', expectedTotalSize: 1 } as any)

		assert.equal((result as any).verified, true)
	})

	it('ignores a reply that arrives after its request timed out', { timeout: 2000 }, async () => {
		const client = new NativeHostClient({ quickMs: 30, longMs: 500 })
		const ports: MockNativePort[] = []
		webextEnv.setConnectNativeHandler(() => {
			const port = makeFakePort(() => { })
			ports.push(port)
			return port
		})

		const first = client.ping()
		await assert.rejects(first, (err: unknown) => isNativeHostError(err, 'HELPER_TIMEOUT'))

		const second = client.ping()
		let secondSettled = false
		second.then(() => { secondSettled = true }, () => { secondSettled = true })
		const current = ports[ports.length - 1]
		reply(current, '1', {})
		await sleep(10)
		assert.equal(secondSettled, false, 'a stale reqId must not resolve a newer request')

		reply(current, '2', {})
		await second
	})
})
