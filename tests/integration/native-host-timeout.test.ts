import '../helpers/webext-env.js'
import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv, MockWebExtEvent, MockNativePort } from '../helpers/webext-env.js'
import { NativeHostClient, PROTOCOL_VERSION, isNativeHostError } from '../../src/background/native-host-client.js'
import { DirectFileChunkStorage } from '../../src/background/direct-chunk-storage.js'
import { localSettings } from '../../src/background/settings.js'

const TIMEOUTS = { quickMs: 50, longMs: 500 }

interface FakeHost {
	highWater: number
	committed: [number, number][]
	stallCheckpoint: boolean
}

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

function newHost(): FakeHost {
	return { highWater: 0, committed: [], stallCheckpoint: false }
}

// The helper's state outlives individual connections, like the real helper's files do.
function fakeHelper(host: FakeHost) {
	return (msg: any, port: MockNativePort) => {
		switch (msg.command) {
			case 'validateDestination':
				reply(port, msg.reqId, {
					valid: true,
					mode: 'explicitFolder',
					source: 'explicit',
					baseRoot: '/tmp/mdm-timeout',
					rootPath: '/tmp/mdm-timeout',
					realRoot: '/tmp/mdm-timeout',
					deviceId: 'device-1',
					promotedFromSubfolder: false,
				})
				return
			case 'openTask':
				reply(port, msg.reqId, {
					maxWriteChunkBytes: 512 * 1024,
					taskUuid: msg.params.taskUuid,
					realRoot: '/tmp/mdm-timeout',
					deviceId: 'device-1',
					partialPath: `${msg.params.taskUuid}.part`,
					metaPath: `${msg.params.taskUuid}.meta.json`,
					committedRanges: host.committed,
					partialSize: host.highWater,
				})
				return
			case 'writeChunk': {
				const bytes = Buffer.from(msg.params.dataBase64, 'base64').length
				host.highWater = Math.max(host.highWater, msg.params.offset + bytes)
				reply(port, msg.reqId, { bytesWritten: bytes })
				return
			}
			case 'checkpoint':
				if (host.stallCheckpoint) return
				host.committed = [[0, host.highWater]]
				reply(port, msg.reqId, { committedRanges: host.committed })
				return
			default:
				reply(port, msg.reqId, {})
		}
	}
}

describe('native-host request timeouts in direct storage', () => {
	afterEach(() => {
		webextEnv.setConnectNativeHandler(undefined)
	})

	it('completes an abort after a stalled checkpoint times out', { timeout: 2000 }, async () => {
		await localSettings.initialization
		const host = newHost()
		webextEnv.setConnectNativeHandler(() => makeFakePort(fakeHelper(host)))
		const storage = new DirectFileChunkStorage(601).setClient(new NativeHostClient(TIMEOUTS))
		await storage.init(false)
		await storage.openForTransfer({ isResume: false, expectedTotalSize: 1024 })
		await storage.writer(0).write(new Uint8Array(1024))

		host.stallCheckpoint = true
		await assert.rejects(
			storage.persist(1024, false),
			(err: unknown) => isNativeHostError(err, 'HELPER_TIMEOUT'),
		)
		await storage.abortTransfer()
	})

	it('resumes from the last durable checkpoint after a timed-out checkpoint', { timeout: 2000 }, async () => {
		await localSettings.initialization
		const host = newHost()
		webextEnv.setConnectNativeHandler(() => makeFakePort(fakeHelper(host)))
		const first = new DirectFileChunkStorage(602).setClient(new NativeHostClient(TIMEOUTS))
		await first.init(false)
		const { destination } = await first.openForTransfer({ isResume: false, expectedTotalSize: 1536 })
		await first.writer(0).write(new Uint8Array(1024))
		await first.persist(1024, false)
		await first.writer(1024).write(new Uint8Array(512))

		host.stallCheckpoint = true
		await assert.rejects(
			first.persist(1536, false),
			(err: unknown) => isNativeHostError(err, 'HELPER_TIMEOUT'),
		)
		host.stallCheckpoint = false

		const resumed = new DirectFileChunkStorage(602).setClient(new NativeHostClient(TIMEOUTS)).setDestination(destination)
		await resumed.init(true)
		const writers = await resumed.load(1536)

		assert.equal(writers.length, 1)
		assert.equal(writers[0].startPosition, 0)
		assert.equal(writers[0].writtenSize, 1024, 'only the checkpointed range may be reused')
	})
})
