import '../helpers/webext-env.js'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NativeHostClient, OpenTaskResult, ValidateDestinationResult, isNativeHostError } from '../../src/background/native-host-client.js'
import { DirectFileChunkStorage } from '../../src/background/direct-chunk-storage.js'
import { localSettings } from '../../src/background/settings.js'
import { Deferred } from '../../src/util/promise.js'

interface OpenCall {
	taskUuid: string
	isResume: boolean
}

function createHostStub() {
	const openCalls: OpenCall[] = []
	const abortCalls: string[] = []
	const cleanupCalls: string[] = []
	const events: string[] = []
	let validationGate: Deferred<void> | undefined
	let openGate: Deferred<void> | undefined

	const validated: ValidateDestinationResult = {
		valid: true,
		mode: 'explicitFolder',
		source: 'explicit',
		baseRoot: '/tmp/mdm-open-race',
		rootPath: '/tmp/mdm-open-race',
		realRoot: '/tmp/mdm-open-race',
		deviceId: 'device-1',
		promotedFromSubfolder: false,
	}

	const client = {
		maxWriteChunkBytes: 512 * 1024,
		onDisconnect: { listen: () => ({ destroy() { } }) },
		validateDestination: async (): Promise<ValidateDestinationResult> => {
			await validationGate?.promise
			return validated
		},
		openTask: async (params: { taskUuid: string; isResume: boolean }): Promise<OpenTaskResult> => {
			openCalls.push({ taskUuid: params.taskUuid, isResume: params.isResume })
			events.push('open:start')
			await openGate?.promise
			events.push('open:end')
			return {
				maxWriteChunkBytes: 512 * 1024,
				taskUuid: params.taskUuid,
				realRoot: validated.realRoot,
				deviceId: validated.deviceId,
				partialPath: `${params.taskUuid}.part`,
				metaPath: `${params.taskUuid}.meta.json`,
				committedRanges: [],
				partialSize: 0,
			}
		},
		abortTask: async (params: { taskUuid: string }) => {
			abortCalls.push(params.taskUuid)
			return {}
		},
		checkpoint: async () => ({ committedRanges: [] as [number, number][] }),
		verifyChecksum: async () => ({ verified: true }),
		cleanupTask: async (params: { taskUuid: string }) => {
			cleanupCalls.push(params.taskUuid)
			return {}
		},
		finalizeTask: async () => {
			events.push('finalize')
			return { completedFilePath: '/tmp/mdm-open-race/done.bin', finalSize: 1024 }
		},
	}

	function hold(set: (gate: Deferred<void> | undefined) => void) {
		const gate = new Deferred<void>()
		set(gate)
		return () => gate.resolve()
	}

	return {
		client: client as unknown as NativeHostClient,
		openCalls,
		abortCalls,
		cleanupCalls,
		events,
		holdValidation: () => hold(gate => { validationGate = gate }),
		holdOpen: () => hold(gate => { openGate = gate }),
	}
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

async function assertWritesRejected(storage: DirectFileChunkStorage) {
	await assert.rejects(
		storage.writeFrame(0, new Uint8Array(16)),
		(err: unknown) => isNativeHostError(err, 'VOLUME_UNAVAILABLE'),
	)
}

describe('DirectFileChunkStorage concurrent transfer open', () => {
	it('issues one openTask and one destination identity when two callers open a task with no destination', { timeout: 5000 }, async () => {
		await localSettings.initialization
		const host = createHostStub()
		const storage = new DirectFileChunkStorage(501).setClient(host.client)
		await storage.init(false)

		const release = host.holdValidation()
		const opens = Promise.all([
			storage.openForTransfer({ isResume: false }),
			storage.openForTransfer({ isResume: false }),
		])
		await tick()
		release()
		const [first, second] = await opens

		assert.equal(host.openCalls.length, 1, 'native host must receive exactly one openTask')
		assert.equal(first.destination.taskUuid, second.destination.taskUuid)
		assert.equal(storage.getDestination()?.taskUuid, host.openCalls[0].taskUuid)
	})

	it('issues one openTask when load and checksum verification both open a closed resumed task', { timeout: 5000 }, async () => {
		await localSettings.initialization
		const host = createHostStub()
		const setup = new DirectFileChunkStorage(502).setClient(host.client)
		await setup.init(false)
		const { destination } = await setup.openForTransfer({ isResume: false, expectedTotalSize: 1024 })
		await setup.abortTransfer()
		host.openCalls.length = 0

		const resumed = new DirectFileChunkStorage(502).setClient(host.client).setDestination(destination)
		await resumed.init(true)
		await Promise.all([
			resumed.load(1024),
			resumed.verifyHostChecksum(undefined, 1024),
		])

		assert.equal(host.openCalls.length, 1, 'native host must receive exactly one openTask')
		assert.equal(host.openCalls[0].taskUuid, destination.taskUuid)
	})

	it('aborts the host session when abortTransfer runs while an open is pending', { timeout: 5000 }, async () => {
		await localSettings.initialization
		const host = createHostStub()
		const storage = new DirectFileChunkStorage(503).setClient(host.client)
		await storage.init(false)

		const releaseOpen = host.holdOpen()
		const opening = storage.openForTransfer({ isResume: false })
		await tick()
		const aborting = storage.abortTransfer()
		releaseOpen()
		await Promise.all([opening, aborting])

		assert.deepEqual(host.abortCalls, [host.openCalls[0].taskUuid])
		await assertWritesRejected(storage)
	})

	it('closes the transfer and cleans up the host task when reset runs while an open is pending', { timeout: 5000 }, async () => {
		await localSettings.initialization
		const host = createHostStub()
		const storage = new DirectFileChunkStorage(504).setClient(host.client)
		await storage.init(false)

		const releaseOpen = host.holdOpen()
		const opening = storage.openForTransfer({ isResume: false })
		await tick()
		const resetting = storage.reset()
		releaseOpen()
		await Promise.all([opening, resetting])

		await assertWritesRejected(storage)
		assert.deepEqual(host.cleanupCalls, [host.openCalls[0].taskUuid])
	})

	it('orders finalization behind an open that is still pending', { timeout: 5000 }, async () => {
		await localSettings.initialization
		const host = createHostStub()
		const storage = new DirectFileChunkStorage(505).setClient(host.client)
		await storage.init(false)

		const releaseOpen = host.holdOpen()
		const opening = storage.openForTransfer({ isResume: false, expectedTotalSize: 1024 })
		await tick()
		const finalizing = storage.finalizeToDisk({ relativeTargetPath: 'done.bin', expectedTotalSize: 1024 })
		await tick()
		releaseOpen()
		await Promise.all([opening, finalizing])

		assert.deepEqual(host.events, ['open:start', 'open:end', 'finalize'])
	})
})
