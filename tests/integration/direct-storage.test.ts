import { describe, it, before, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { webextEnv } from '../helpers/webext-env.js'
import { makeTestPayload } from '../helpers/range-server.js'
import { NativeHostClient, isNativeHostError } from '../../src/background/native-host-client.js'
import { DIRECT_MAX_INFLIGHT_BYTES, DirectFileChunkStorage } from '../../src/background/direct-chunk-storage.js'
import { localSettings } from '../../src/background/settings.js'
import { Deferred } from '../../src/util/promise.js'

describe('DirectFileChunkStorage integration', () => {
	const tempDirs: string[] = []
	function mkTmp(prefix = 'mdm-dcs-') {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
		tempDirs.push(dir)
		return dir
	}

	before(async () => {
		await localSettings.initialization
	})

	afterEach(async () => {
		webextEnv.enableRealNativeHostBridge(false)
		webextEnv.setConnectNativeHandler(undefined)
		await webextEnv.closeRealNativeHosts()
		webextEnv.resetIndexedDB()
		while (tempDirs.length) {
			fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
		}
	})

	it('writes 256+ KiB split frames directly to disk, recovers from checkpoint, verifies checksum, and finalizes without IndexedDB', async () => {
		webextEnv.enableRealNativeHostBridge(true)
		const client = new NativeHostClient()
		const destDir = mkTmp()
		await webextEnv.setStorage({
			destinationMode: 'explicitFolder',
			destinationPath: destDir,
			destinationSubfolder: '',
		})

		const payload = makeTestPayload(700 * 1024) // > 2 x 256 KiB frames
		const sha256 = createHash('sha256').update(payload).digest('hex')

		const storage = new DirectFileChunkStorage(42).setClient(client)
		await storage.init(false)
		const opened = await storage.openForTransfer({ isResume: false, expectedTotalSize: payload.length })
		assert.equal(storage.maxWriteFrameBytes, 512 * 1024)

		try {
			const w0 = storage.writer(0)
			const w1 = storage.writer(400 * 1024)

			await w1.write(payload.subarray(400 * 1024))
			await storage.persist(payload.length, false)
			await storage.abortTransfer()

			// Resume in a fresh DirectFileChunkStorage instance from persisted destination snapshot
			const resumedStorage = new DirectFileChunkStorage(42).setClient(client).setDestination(opened.destination)
			await resumedStorage.init(true)
			const loadedWriters = await resumedStorage.load(payload.length)
			assert.equal(loadedWriters.length, 1)
			assert.equal(loadedWriters[0].startPosition, 400 * 1024)
			assert.equal(loadedWriters[0].writtenSize, payload.length - 400 * 1024)

			const firstWriter = resumedStorage.writer(0)
			await firstWriter.write(payload.subarray(0, 400 * 1024))
			await resumedStorage.persist(payload.length, true)

			const check = await resumedStorage.verifyHostChecksum(sha256, payload.length)
			assert.equal(check.verified, true)

			const finalized = await resumedStorage.finalizeToDisk({
				relativeTargetPath: '文件夹/direct-payload_🚀.bin',
				expectedTotalSize: payload.length,
				checksum: sha256,
			})
			assert.deepEqual(new Uint8Array(fs.readFileSync(finalized.completedFilePath)), payload)

			// Verify no IndexedDB segments database was populated
			const dbs = await indexedDB.databases()
			assert.equal(dbs.some(d => d.name === 'segments' || d.name === 'files'), false)
		} finally {
			client.disconnect()
		}
	})

	it('lets acknowledgments run when a pending frame needs more than the remaining byte credit', { timeout: 5000 }, async () => {
		webextEnv.enableRealNativeHostBridge(true)
		const client = new NativeHostClient()
		await webextEnv.setStorage({
			destinationMode: 'explicitFolder',
			destinationPath: mkTmp(),
			destinationSubfolder: '',
		})
		const storage = new DirectFileChunkStorage(43).setClient(client)
		await storage.init(false)
		await storage.openForTransfer({ isResume: false })
		const acks: Deferred<{ bytesWritten: number }>[] = []
		client.writeChunk = () => {
			const ack = new Deferred<{ bytesWritten: number }>()
			acks.push(ack)
			return ack.promise
		}
		try {
			const frame = new Uint8Array(storage.maxWriteFrameBytes)
			const partial = new Uint8Array(frame.length - 64 * 1024)
			const writes: Promise<void>[] = []
			for (let offset = 0; offset < DIRECT_MAX_INFLIGHT_BYTES; offset += frame.length) {
				writes.push(storage.writeFrame(offset, offset + frame.length === DIRECT_MAX_INFLIGHT_BYTES ? partial : frame))
			}
			assert.equal(storage.availableWriteBudget(), 64 * 1024)
			writes.push(storage.writeFrame(DIRECT_MAX_INFLIGHT_BYTES - 64 * 1024, new Uint8Array(96 * 1024)))

			await new Promise(resolve => setTimeout(resolve, 0))
			assert.equal(acks.length, writes.length - 1)
			acks[0].resolve({ bytesWritten: frame.length })
			await writes[0]
			assert.equal(acks.length, writes.length)
			for (const ack of acks) ack.resolve({ bytesWritten: 0 })
			await Promise.all(writes)
			assert.equal(storage.availableWriteBudget(), DIRECT_MAX_INFLIGHT_BYTES)
		} finally {
			for (const ack of acks) ack.resolve({ bytesWritten: 0 })
			client.disconnect()
		}
	})

	it('surfaces RECOVERY_MISMATCH when checkpoint/partial file is missing or corrupt on resume', async () => {
		webextEnv.enableRealNativeHostBridge(true)
		const client = new NativeHostClient()
		const destDir = mkTmp()
		await webextEnv.setStorage({
			destinationMode: 'explicitFolder',
			destinationPath: destDir,
			destinationSubfolder: '',
		})

		const storage = new DirectFileChunkStorage(77).setClient(client)
		await storage.init(false)
		const opened = await storage.openForTransfer({ isResume: false, expectedTotalSize: 1024 })
		const w = storage.writer(0)
		await w.write(new Uint8Array(256))
		await storage.persist(1024, false)
		await storage.abortTransfer()

		// Corrupt partial file size below checkpointed length
		const partialPath = path.join(opened.destination.realRoot || opened.destination.rootPath, opened.destination.partialRelPath)
		fs.writeFileSync(partialPath, 'short', 'utf8')

		const resumed = new DirectFileChunkStorage(77).setClient(client).setDestination(opened.destination)
		await resumed.init(true)
		await assert.rejects(
			resumed.load(1024),
			(err: any) => isNativeHostError(err, 'RECOVERY_MISMATCH')
		)
		client.disconnect()
	})
})
