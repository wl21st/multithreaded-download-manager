import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { webextEnv, recorded } from '../helpers/webext-env.js'
import { RangeServer, makeTestPayload } from '../helpers/range-server.js'
import { backgroundRemote } from '../../src/common/common.js'
import { TaskData, MultithreadedTaskData } from '../../src/common/task-data.js'
import { nativeHostClient } from '../../src/background/native-host-client.js'

webextEnv.enableWebRequestFetchBridge(true)

async function waitUntil(predicate: () => boolean, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs
	while (!predicate()) {
		if (Date.now() > deadline) {
			throw new Error('Timed out waiting for E2E condition')
		}
		await new Promise(r => setTimeout(r, 15))
	}
}

describe('End-to-end direct-to-disk download lifecycle (real native-host/host.mjs)', () => {
	const server = new RangeServer()
	const tempDirs: string[] = []
	let Task!: typeof import('../../src/background/task.js').Task

	function mkTmp(prefix = 'mdm-e2e-') {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
		tempDirs.push(dir)
		return dir
	}

	before(async () => {
		await server.start()
		await import('../../src/background/background.js')
		Task = (await import('../../src/background/task.js')).Task
		await Task.initialization
	})

	afterEach(async () => {
		for (const t of [...(Task as any).list]) {
			t.remove()
		}
		await new Promise(r => setTimeout(r, 25))
		nativeHostClient.disconnect()
		webextEnv.enableRealNativeHostBridge(false)
		await webextEnv.closeRealNativeHosts()
		server.clearRoutes()
		while (tempDirs.length) {
			fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
		}
	})

	after(async () => {
		await server.close()
		webextEnv.enableWebRequestFetchBridge(false)
	})

	it('executes multi-thread download, pause/reload recovery, SHA-256 verification, collision-free Unicode finalization, and native delete without IndexedDB staging', async () => {
		webextEnv.enableRealNativeHostBridge(true)
		const baseDir = mkTmp()
		const unicodeDest = path.join(baseDir, '目标目录_📦')
		fs.mkdirSync(unicodeDest)

		// Configure via explicitFolder + ..-promoted subfolder pointing to unicodeDest
		const dummySubBase = path.join(baseDir, 'sub')
		fs.mkdirSync(dummySubBase)
		await webextEnv.setStorage({
			destinationMode: 'explicitFolder',
			destinationPath: dummySubBase,
			destinationSubfolder: '../目标目录_📦',
		})

		const payload = makeTestPayload(768 * 1024) // 768 KiB across multiple 256 KiB frames
		const sha256 = createHash('sha256').update(payload).digest('hex')
		server.setRoute('/e2e.bin', {
			data: payload,
			acceptRanges: true,
			chunkSize: 32 * 1024,
			chunkDelayMs: 50,
		})

		// Pre-create colliding file to verify collision-free finalization preserves original
		const existingCollision = path.join(unicodeDest, '测试视频_🚀.bin')
		fs.writeFileSync(existingCollision, 'original-user-file', 'utf8')

		const task = await Task.create({
			...TaskData.default(),
			url: server.url('/e2e.bin'),
			filenameTemplate: '测试视频_🚀.bin',
			maxThreads: 4,
			minChunkSize: 64,
			maxRetries: 2,
			checksum: sha256,
		} as MultithreadedTaskData)

		// Let threads download part of the file, then pause and wait for durable checkpoint
		await waitUntil(() => task.data.totalSize === payload.length && task.data.destination !== undefined)
		const ranges = () => server.requests.flatMap(request =>
			typeof request.headers.range === 'string' ? [request.headers.range] : [])
		await waitUntil(() => ranges().length === 4)
		const segmentSize = payload.length / 4
		assert.deepEqual(ranges().sort(), Array.from({ length: 4 }, (_, i) =>
			`bytes=${i * segmentSize}-${(i + 1) * segmentSize - 1}`).sort())
		await new Promise(r => setTimeout(r, 40))
		task.pause()
		assert.equal(task.data.state, 'paused')

		const metaFile = path.join(
			task.data.destination!.realRoot!,
			task.data.destination!.metaRelPath
		)
		await waitUntil(() => {
			if (!fs.existsSync(metaFile)) return false
			try {
				const meta = JSON.parse(fs.readFileSync(metaFile, 'utf-8'))
				return Array.isArray(meta.committedRanges) && meta.committedRanges.length > 0
			} catch {
				return false
			}
		})

		// Simulate browser restart: wait for pause flush/abort to settle, drop in-memory task, and disconnect host
		await (task as any).flushBeforeRemove.sync(() => { })
		const committedAtPause = JSON.parse(fs.readFileSync(metaFile, 'utf-8')).committedRanges as [number, number][]
		const committedBytes = committedAtPause.reduce((sum, [, length]) => sum + length, 0)
		assert.ok(committedBytes < payload.length,
			'pause must land mid-download so the reload has ranges left to fetch')
		const savedData = { ...task.data, creationDate: new Date(task.data.creationDate) }
		const savedId = task.id
		const idx = (Task as any).list.indexOf(task)
		if (idx >= 0) (Task as any).list.splice(idx, 1)
		nativeHostClient.disconnect()
		await new Promise(r => setTimeout(r, 30))

		server.setRoute('/e2e.bin', {
			data: payload,
			acceptRanges: true,
			chunkSize: 64 * 1024,
		})
		const reloaded = await Task.create(savedData, savedId)
		reloaded.start()

		await waitUntil(() => reloaded.data.state === 'completed')
		const resumedRanges = ranges().slice(4)
		assert.ok(resumedRanges.length > 0)
		assert.ok(resumedRanges.every(range => /^bytes=\d+-\d+$/.test(range)))
		assert.ok(reloaded.data.completedFilePath)
		assert.equal(path.basename(reloaded.data.completedFilePath!), '测试视频_🚀_001.bin')
		assert.equal(fs.readFileSync(existingCollision, 'utf8'), 'original-user-file')
		assert.deepEqual(new Uint8Array(fs.readFileSync(reloaded.data.completedFilePath!)), payload)

		const partFile = path.join(
			reloaded.data.destination!.realRoot!,
			reloaded.data.destination!.partialRelPath
		)
		assert.equal(fs.existsSync(partFile), false)
		assert.equal(fs.existsSync(metaFile), false)

		// Verify zero IndexedDB payload segments written
		const dbs = await indexedDB.databases()
		assert.equal(dbs.some(d => d.name === 'segments' || d.name === 'files'), false)

		// Explicit deleteTaskFile removes the completed file
		const delRes = await backgroundRemote.deleteTaskFile(reloaded.id)
		assert.equal(delRes.ok, true)
		assert.equal(fs.existsSync(reloaded.data.completedFilePath!), false)
	})

	it('reconciles a completed publication after Firefox loses the finalization reply', async () => {
		const { createTaskDestinationSnapshot, validateDestinationConfig } = await import('../../src/background/destination.js')
		webextEnv.enableRealNativeHostBridge(true)
		const destDir = mkTmp()
		const taskId = 98
		const destination = createTaskDestinationSnapshot(taskId, await validateDestinationConfig({
			destinationMode: 'explicitFolder', destinationPath: destDir,
		}))
		const { taskUuid, rootPath } = destination
		const filename = 'recovered-publication.bin'
		const payload = makeTestPayload(4096)
		const totalSize = payload.byteLength
		await nativeHostClient.openTask({ taskUuid, rootPath, isResume: false, expectedTotalSize: totalSize })
		await nativeHostClient.writeChunk({ taskUuid, offset: 0, data: payload })
		const published = await nativeHostClient.finalizeTask({ taskUuid, relativeTargetPath: filename, expectedTotalSize: totalSize })
		const record = path.join(destDir, '.mdm-partial', `${taskUuid}.publication.json`)
		assert.ok(fs.existsSync(record))
		nativeHostClient.disconnect()
		await webextEnv.closeRealNativeHosts()

		const task = await Task.create({
			...TaskData.default(), url: server.url('/no-refetch'), state: 'saving', filenameTemplate: filename,
			storageAPI: 'DirectFile', totalSize, destination, finalizationReady: true,
		} as MultithreadedTaskData, taskId)
		await waitUntil(() => task.data.state === 'completed')
		await waitUntil(() => !fs.existsSync(record))
		assert.equal(task.data.completedFilePath, published.completedFilePath)
		assert.deepEqual(new Uint8Array(fs.readFileSync(published.completedFilePath)), payload)
		assert.equal(server.requests.length, 0)
	})

	it('publishes concurrent same-name downloads to distinct numbered paths and stores the published names', async () => {
		webextEnv.enableRealNativeHostBridge(true)
		const destinationPath = mkTmp('mdm-concurrent-collision-')
		webextEnv.resetRecorded()
		await webextEnv.setStorage({
			destinationMode: 'explicitFolder',
			destinationPath,
			destinationSubfolder: '',
		})
		const payloadA = makeTestPayload(64 * 1024, 31)
		const payloadB = makeTestPayload(64 * 1024, 97)
		const repeatedPayload = makeTestPayload(4096, 53)
		server.setRoute('/repeat-me', { data: repeatedPayload, acceptRanges: false })
		server.setRoute('/same-name-a', { data: payloadA, acceptRanges: false, chunkSize: 1024, chunkDelayMs: 1 })
		server.setRoute('/same-name-b', { data: payloadB, acceptRanges: false, chunkSize: 1024, chunkDelayMs: 1 })

		const original = await Task.createAdmittedBatch([{
			...TaskData.default(),
			url: server.url('/repeat-me'),
			filenameTemplate: 'repeat-me.bin',
		}])
		const originalResult = original[0]
		assert.equal(originalResult.outcome, 'created')
		if (originalResult.outcome !== 'created') throw new Error('Task creation failed')
		const originalTaskId = originalResult.taskId
		await waitUntil(() => Task.get(originalTaskId)?.data.state === 'completed')
		const repeatedRequestCount = server.requests.filter(request => request.url === '/repeat-me').length

		const results = await Task.createAdmittedBatch([
			{ ...TaskData.default(), url: `${server.url('/repeat-me')}#fragment`, filenameTemplate: 'ignored-duplicate.bin' },
			{ ...TaskData.default(), url: server.url('/same-name-a'), filenameTemplate: 'shared-result.bin' },
			{ ...TaskData.default(), url: server.url('/same-name-b'), filenameTemplate: 'shared-result.bin' },
		])
		assert.deepEqual(results.map(v => v.outcome), ['duplicate', 'created', 'created'])
		assert.equal(recorded.notificationsCreateCalls.length, 1)
		assert.equal(server.requests.filter(request => request.url === '/repeat-me').length, repeatedRequestCount)
		const tasks = results.slice(1).map(result => {
			if (result.outcome !== 'created') throw new Error('Task creation failed')
			return Task.get(result.taskId)!
		})
		await waitUntil(() => tasks.every(task => task.data.state === 'completed'))
		const names = tasks.map(task => path.basename(task.data.completedFilePath!)).sort()
		assert.deepEqual(names, ['shared-result.bin', 'shared-result_001.bin'])
		assert.deepEqual(tasks.map(task => path.basename(task.data.filename!)).sort(), names)
		assert.deepEqual(tasks.map(task => new Uint8Array(fs.readFileSync(task.data.completedFilePath!))).sort(
			(a, b) => a[0] - b[0]), [payloadA, payloadB].sort((a, b) => a[0] - b[0]))
	})

	it('reuses only checkpointed ranges and re-downloads uncheckpointed tail after an abrupt host crash', async () => {
		const { NativeHostClient } = await import('../../src/background/native-host-client.js')
		webextEnv.enableRealNativeHostBridge(true)
		const destDir = mkTmp('mdm-crash-')
		const totalSize = 512 * 1024
		const half = 256 * 1024
		const expectedPayload = makeTestPayload(totalSize)
		const sha256 = createHash('sha256').update(expectedPayload).digest('hex')

		const client1 = new NativeHostClient()
		const taskUuid = 'task-crash-tail-1'
		const opened1 = await client1.openTask({
			taskUuid,
			taskId: 99,
			rootPath: destDir,
			isResume: false,
			expectedTotalSize: totalSize,
		})

		// Write first half and commit checkpoint durably
		await client1.writeChunk({
			taskUuid,
			offset: 0,
			data: expectedPayload.subarray(0, half),
		})
		await client1.checkpoint({ taskUuid, totalSize })

		// Write uncheckpointed bogus tail [half .. half + 128 KiB), then simulate abrupt process termination
		await client1.writeChunk({
			taskUuid,
			offset: half,
			data: new Uint8Array(128 * 1024).fill(0xee),
		})
		await webextEnv.closeRealNativeHosts()
		client1.disconnect()

		// Reconnect after crash and reopen for resume -> only checkpointed range [0, 256 KiB) is reused
		const client2 = new NativeHostClient()
		try {
			const reopened = await client2.openTask({
				taskUuid,
				taskId: 99,
				rootPath: destDir,
				isResume: true,
				expectedTotalSize: totalSize,
			})
			assert.deepEqual(reopened.committedRanges, [[0, half]])
			assert.equal(reopened.partialSize, half + 128 * 1024)
			assert.equal(fs.existsSync(opened1.partialPath), true)

			// Re-write the uncheckpointed tail cleanly, checkpoint, verify SHA-256, and finalize
			await client2.writeChunk({
				taskUuid,
				offset: half,
				data: expectedPayload.subarray(half),
			})
			await client2.checkpoint({ taskUuid, totalSize })
			const finalized = await client2.finalizeTask({
				taskUuid,
				relativeTargetPath: 'recovered-after-crash.bin',
				expectedTotalSize: totalSize,
				checksum: sha256,
			})
			assert.deepEqual(new Uint8Array(fs.readFileSync(finalized.completedFilePath)), expectedPayload)
		} finally {
			client2.disconnect()
		}
	})
})
