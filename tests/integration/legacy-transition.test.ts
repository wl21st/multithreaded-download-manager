import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { webextEnv, recorded } from '../helpers/webext-env.js'
import { makeTestPayload } from '../helpers/range-server.js'
import { SimpleStorage } from '../../src/util/storage.js'
import { backgroundRemote } from '../../src/common/common.js'
import { TaskData, MultithreadedTaskData } from '../../src/common/task-data.js'
import { nativeHostClient } from '../../src/background/native-host-client.js'

describe('Legacy IndexedDB task transition integration', () => {
	const tempDirs: string[] = []
	let Task!: typeof import('../../src/background/task.js').Task

	function mkTmp(prefix = 'mdm-legacy-') {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
		tempDirs.push(dir)
		return dir
	}

	before(async () => {
		// Seed a legacy paused SegmentedFile task and a finalizationReady task before importing background/task
		const tasksDB = await SimpleStorage.create('tasks')
		const segDB = await SimpleStorage.create('segments')

		const partialPayload = makeTestPayload(2048)
		await tasksDB.set(81, {
			type: 'MultithreadedTask',
			url: 'https://example.com/legacy-partial.bin',
			filenameTemplate: 'legacy-partial.bin',
			state: 'downloading', // should be paused safely on upgrade, never auto-restarted
			creationDate: new Date(),
			inum: 1,
			maxThreads: 2,
			minChunkSize: 1024,
			maxRetries: 2,
			totalSize: 4096,
			canResume: true,
			storageAPI: 'SegmentedFile',
		})
		await segDB.set([81, 0], new Blob([partialPayload]))

		const completePayload = makeTestPayload(1024)
		const completeSha256 = createHash('sha256').update(completePayload).digest('hex')
		await tasksDB.set(82, {
			type: 'MultithreadedTask',
			url: 'https://example.com/legacy-ready.bin',
			filenameTemplate: 'legacy-ready.bin',
			state: 'failed',
			error: 'Previous save failed',
			creationDate: new Date(),
			inum: 2,
			maxThreads: 1,
			minChunkSize: 1024,
			maxRetries: 0,
			totalSize: 1024,
			canResume: false,
			finalizationReady: true,
			checksum: completeSha256,
			storageAPI: 'SegmentedFile',
		})
		await segDB.set([82, 0], new Blob([completePayload]))

		tasksDB.close()
		segDB.close()

		await import('../../src/background/background.js')
		Task = (await import('../../src/background/task.js')).Task
		await Task.initialization
	})

	afterEach(async () => {
		nativeHostClient.disconnect()
		webextEnv.enableRealNativeHostBridge(false)
		webextEnv.setConnectNativeHandler(undefined)
		await webextEnv.closeRealNativeHosts()
		webextEnv.setDownloadHandler(undefined)
		webextEnv.resetRecorded()
		while (tempDirs.length) {
			fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
		}
	})

	after(() => {
		for (const t of [...(Task as any).list]) {
			t.remove()
		}
	})

	it('preserves legacy staged bytes on startup without auto-restarting and migrates safely to DirectFile', async () => {
		const task81 = Task.get(81)!
		assert.ok(task81)
		assert.equal(task81.data.state, 'paused')
		assert.equal(task81.data.legacyTransitionState, 'pending')
		assert.equal(task81.data.legacyStagedBytes, 2048)
		assert.equal((task81.data as MultithreadedTaskData).storageAPI, 'SegmentedFile')

		// Calling start() on pending legacy task refuses silent download/discard
		await task81.start()
		assert.equal(task81.data.state, 'failed')
		assert.equal(task81.data.legacyTransitionState, 'pending')

		// If destination is unmounted/unavailable, migration fails safely and leaves legacy bytes intact!
		webextEnv.enableRealNativeHostBridge(true)
		const baseDir = mkTmp()
		await webextEnv.setStorage({
			destinationMode: 'explicitFolder',
			destinationPath: path.join(baseDir, 'missing-drive'),
			destinationSubfolder: '',
		})
		const failedMig = await backgroundRemote.migrateLegacyTask(81)
		assert.equal(failedMig.ok, false)
		assert.equal((task81.data as MultithreadedTaskData).storageAPI, 'SegmentedFile')
		assert.equal(task81.data.legacyTransitionState, 'pending')

		const segDBCheck = await SimpleStorage.create('segments')
		const keysBefore = await segDBCheck.keys()
		assert.ok((keysBefore as any[]).some(k => Array.isArray(k) && k[0] === 81))
		segDBCheck.close()

		// Now point to a valid writable destination -> migrate streams bytes to disk and clears legacy IDB bytes
		const validDir = mkTmp()
		await webextEnv.setStorage({
			destinationMode: 'explicitFolder',
			destinationPath: validDir,
			destinationSubfolder: '',
		})
		const okMig = await backgroundRemote.migrateLegacyTask(81)
		assert.equal(okMig.ok, true)
		assert.equal((task81.data as MultithreadedTaskData).storageAPI, 'DirectFile')
		assert.equal(task81.data.legacyTransitionState, 'migrated')
		assert.ok(task81.data.destination)

		const partFile = path.join(task81.data.destination!.realRoot!, task81.data.destination!.partialRelPath)
		assert.equal(fs.existsSync(partFile), true)
		assert.deepEqual(new Uint8Array(fs.readFileSync(partFile)), makeTestPayload(2048))

		const segDBAfter = await SimpleStorage.create('segments')
		const keysAfter = await segDBAfter.keys()
		assert.equal((keysAfter as any[]).some(k => Array.isArray(k) && k[0] === 81), false)
		segDBAfter.close()
	})

	it('migrates MutableFile checkpoint ranges without including holes or checkpoint bytes', async () => {
		const { MutableFileChunkStorage } = await import('../../src/background/chunk-storage.js')
		const { streamLegacyTaskToDirectStorage } = await import('../../src/background/legacy-migration.js')
		const destDir = mkTmp()
		await webextEnv.setStorage({ destinationMode: 'explicitFolder', destinationPath: destDir })
		webextEnv.enableRealNativeHostBridge(true)

		const totalSize = 6
		const checkpoint = new Float64Array([4, 0, 2, 4, 2])
		const fileBytes = new Uint8Array(totalSize + checkpoint.byteLength)
		fileBytes.set([11, 22, 0, 0, 55, 66])
		fileBytes.set(new Uint8Array(checkpoint.buffer), totalSize)
		const legacyStorage = new MutableFileChunkStorage(83)
		legacyStorage.file = {
			read: async (length: number, offset: number) => fileBytes.slice(offset, offset + length).buffer,
		} as typeof legacyStorage.file
		await legacyStorage.load(totalSize)

		const { destination, committedRanges } = await streamLegacyTaskToDirectStorage({
			taskId: 83, legacyStorage, storageAPI: 'MutableFile', totalSize, finalizationReady: false,
		})
		assert.deepEqual(committedRanges, [[0, 2], [4, 2]])
		const reopened = await nativeHostClient.openTask({
			taskUuid: destination.taskUuid, rootPath: destination.rootPath, isResume: true, expectedTotalSize: totalSize,
		})
		assert.equal(reopened.partialSize, totalSize)
		assert.deepEqual(reopened.committedRanges, [[0, 2], [4, 2]])
		await nativeHostClient.writeChunk({ taskUuid: destination.taskUuid, offset: 2, data: new Uint8Array([33, 44]) })
		const saved = await nativeHostClient.finalizeTask({
			taskUuid: destination.taskUuid, relativeTargetPath: 'legacy-recovered.bin', expectedTotalSize: totalSize,
		})
		assert.deepEqual([...fs.readFileSync(saved.completedFilePath)], [11, 22, 33, 44, 55, 66])
	})

	it('allows finishing an already-ready legacy export or restarting onto DirectFile', async () => {
		const task82 = Task.get(82)!
		assert.ok(task82)
		assert.equal(task82.data.legacyTransitionState, 'pending')
		assert.equal(task82.data.finalizationReady, true)

		webextEnv.setDownloadHandler(opts => {
			setTimeout(() => webextEnv.events.downloadsOnChanged.dispatch({ id: 901, state: { current: 'complete' } }), 0)
			return 901
		})

		const exportRes = await backgroundRemote.finishLegacyExport(82)
		assert.equal(exportRes.ok, true)
		assert.equal(task82.data.state, 'completed')
		assert.equal(recorded.downloadCalls.length, 1)

		// Restarting a fresh legacy task switches it to DirectFile and clears legacy bytes
		const segDB = await SimpleStorage.create('segments')
		await segDB.set([90, 0], new Blob([new Uint8Array(512)]))
		segDB.close()

		const tempLegacy = await Task.create({
			...TaskData.default(),
			url: 'https://example.com/restart.bin',
			filenameTemplate: 'restart.bin',
			state: 'paused',
			storageAPI: 'SegmentedFile',
			totalSize: 1024,
			legacyTransitionState: 'pending',
			legacyStagedBytes: 512,
			legacyStorageAPI: 'SegmentedFile',
		} as MultithreadedTaskData, 90)

		webextEnv.enableRealNativeHostBridge(true)
		const validDir = mkTmp()
		await webextEnv.setStorage({
			destinationMode: 'explicitFolder',
			destinationPath: validDir,
			destinationSubfolder: '',
		})
		const restartRes = await backgroundRemote.restartLegacyTaskDirect(90)
		assert.equal(restartRes.ok, true)
		assert.equal((tempLegacy.data as MultithreadedTaskData).storageAPI, 'DirectFile')
		assert.equal(tempLegacy.data.legacyTransitionState, 'migrated')
	})
})
