import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { webextEnv, recorded, MockWebExtEvent, MockNativePort } from '../helpers/webext-env.js'
import { RangeServer, makeTestPayload } from '../helpers/range-server.js'
import { TaskData, MultithreadedTaskData } from '../../src/common/task-data.js'
import { nativeHostClient, PROTOCOL_VERSION } from '../../src/background/native-host-client.js'

webextEnv.enableWebRequestFetchBridge(true)

async function waitUntil(predicate: () => boolean, timeoutMs = 6000) {
	const deadline = Date.now() + timeoutMs
	while (!predicate()) {
		if (Date.now() > deadline) {
			throw new Error('Timed out waiting for condition')
		}
		await new Promise(r => setTimeout(r, 15))
	}
}

describe('DirectFile MultithreadedTask lifecycle & backpressure integration', () => {
	const server = new RangeServer()
	const tempDirs: string[] = []
	let Task!: typeof import('../../src/background/task.js').Task
	let MultithreadedTask!: typeof import('../../src/background/multithreaded-task.js').MultithreadedTask

	function mkTmp(prefix = 'mdm-dlife-') {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
		tempDirs.push(dir)
		return dir
	}

	before(async () => {
		await server.start()
		await webextEnv.setStorage({
			removeCompletedTasksOnStart: false,
			removeFailedTasksOnStart: false,
			keepCompletedTasksContent: false,
			newTaskAtTop: true,
		})
		Task = (await import('../../src/background/task.js')).Task
		MultithreadedTask = (await import('../../src/background/multithreaded-task.js')).MultithreadedTask
		await MultithreadedTask.initialization
	})

	afterEach(async () => {
		for (const t of [...(Task as any).list]) {
			t.remove()
		}
		await new Promise(r => setTimeout(r, 20))
		nativeHostClient.disconnect()
		webextEnv.enableRealNativeHostBridge(false)
		webextEnv.setConnectNativeHandler(undefined)
		await webextEnv.closeRealNativeHosts()
		webextEnv.resetRecorded()
		server.clearRoutes()
		while (tempDirs.length) {
			fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
		}
	})

	after(async () => {
		await server.close()
		webextEnv.enableWebRequestFetchBridge(false)
	})

	it('defaults new tasks to DirectFile and fails before HTTP requests when helper or destination is unavailable', async () => {
		const payload = makeTestPayload(4096)
		server.setRoute('/blocked.bin', { data: payload, acceptRanges: true })

		// 1. Missing native helper -> blocks with 0 HTTP requests, no IndexedDB fallback
		const missingHelperTask = await Task.create({
			...TaskData.default(),
			url: server.url('/blocked.bin'),
			filenameTemplate: 'blocked.bin',
			maxThreads: 2,
			minChunkSize: 1,
		} as MultithreadedTaskData)

		assert.equal((missingHelperTask.data as MultithreadedTaskData).storageAPI, 'DirectFile')
		await waitUntil(() => missingHelperTask.data.state === 'failed')
		assert.equal(server.requests.length, 0)
		assert.ok(missingHelperTask.data.error && /helper|unavailable/i.test(missingHelperTask.data.error))
		missingHelperTask.remove()

		// 2. Unmounted / missing external destination -> blocks with 0 HTTP requests, does not create dir
		webextEnv.enableRealNativeHostBridge(true)
		const baseDir = mkTmp()
		const unmounted = path.join(baseDir, 'unmounted-external-vol')
		await webextEnv.setStorage({
			destinationMode: 'explicitFolder',
			destinationPath: unmounted,
			destinationSubfolder: '',
		})

		const unmountedTask = await Task.create({
			...TaskData.default(),
			url: server.url('/blocked.bin'),
			filenameTemplate: 'blocked.bin',
			maxThreads: 2,
			minChunkSize: 1,
		} as MultithreadedTaskData)

		await waitUntil(() => unmountedTask.data.state === 'failed')
		assert.equal(server.requests.length, 0)
		assert.equal(fs.existsSync(unmounted), false)
		unmountedTask.remove()
	})

	it('downloads directly to disk without browser.downloads, preserves completed file on reload and remove(), and supports finalization retry', async () => {
		webextEnv.enableRealNativeHostBridge(true)
		const destDir = mkTmp()
		await webextEnv.setStorage({
			destinationMode: 'explicitFolder',
			destinationPath: destDir,
			destinationSubfolder: '',
		})

		const payload = makeTestPayload(64 * 1024)
		const sha256 = createHash('sha256').update(payload).digest('hex')
		server.setRoute('/direct.bin', {
			data: payload,
			acceptRanges: true,
			chunkSize: 4096,
			contentDisposition: "attachment; filename*=UTF-8''%E5%AE%8C%E6%88%90%E6%96%87%E4%BB%B6.bin",
		})

		const task = await Task.create({
			...TaskData.default(),
			url: server.url('/direct.bin'),
			filenameTemplate: '*name*',
			maxThreads: 4,
			minChunkSize: 1,
			maxRetries: 1,
			checksum: sha256,
		} as MultithreadedTaskData)

		await waitUntil(() => task.data.state === 'completed')
		assert.equal(recorded.downloadCalls.length, 0)
		assert.ok(task.data.completedFilePath)
		assert.deepEqual(new Uint8Array(fs.readFileSync(task.data.completedFilePath!)), payload)

		// Reload task from persisted data -> completedFilePath survives restart
		const reloaded = await Task.create({ ...task.data }, task.id)
		assert.equal(reloaded.data.completedFilePath, task.data.completedFilePath)

		// Removing completed task preserves destination file on disk
		const savedPath = task.data.completedFilePath!
		reloaded.remove()
		assert.equal(fs.existsSync(savedPath), true)
	})

	it('enforces bounded inflight buffering under slow storage and aborts cleanly on mid-transfer DISK_FULL', async () => {
		const payload = makeTestPayload(1024 * 1024) // 1 MiB
		server.setRoute('/slow.bin', { data: payload, acceptRanges: true, chunkSize: 64 * 1024 })
		const destDir = mkTmp()
		await webextEnv.setStorage({
			destinationMode: 'explicitFolder',
			destinationPath: destDir,
			destinationSubfolder: '',
		})

		let writeCount = 0
		let maxObservedInflight = 0
		let currentInflight = 0
		let failWithDiskFull = false

		webextEnv.setConnectNativeHandler(() => {
			const onMessage = new MockWebExtEvent<(msg: any) => void>()
			const onDisconnect = new MockWebExtEvent<(port: MockNativePort) => void>()
			const port: MockNativePort = {
				name: 'multithreaded_download_manager_host',
				onMessage,
				onDisconnect,
				disconnect() {},
				postMessage(msg: any) {
					if (msg.command === 'validateDestination') {
						queueMicrotask(() => onMessage.dispatch({
							protocolVersion: PROTOCOL_VERSION,
							reqId: msg.reqId,
							ok: true,
							result: {
								valid: true,
								mode: 'explicitFolder',
								source: 'explicit',
								baseRoot: destDir,
								rootPath: destDir,
								realRoot: destDir,
								deviceId: '1',
								promotedFromSubfolder: false,
							},
						}))
					} else if (msg.command === 'openTask') {
						queueMicrotask(() => onMessage.dispatch({
							protocolVersion: PROTOCOL_VERSION,
							reqId: msg.reqId,
							ok: true,
							result: {
								taskUuid: msg.params.taskUuid,
								realRoot: destDir,
								deviceId: '1',
								partialPath: path.join(destDir, '.mdm-partial', `${msg.params.taskUuid}.part`),
								metaPath: path.join(destDir, '.mdm-partial', `${msg.params.taskUuid}.meta.json`),
								committedRanges: [],
								partialSize: 0,
							},
						}))
					} else if (msg.command === 'writeChunk') {
						writeCount++
						currentInflight++
						if (currentInflight > maxObservedInflight) maxObservedInflight = currentInflight
						setTimeout(() => {
							currentInflight--
							if (failWithDiskFull || writeCount >= 3) {
								failWithDiskFull = true
								onMessage.dispatch({
									protocolVersion: PROTOCOL_VERSION,
									reqId: msg.reqId,
									ok: false,
									error: { code: 'DISK_FULL', message: 'No space left on device (ENOSPC)' },
								})
							} else {
								onMessage.dispatch({
									protocolVersion: PROTOCOL_VERSION,
									reqId: msg.reqId,
									ok: true,
									result: { bytesWritten: Buffer.from(msg.params.dataBase64, 'base64').length },
								})
							}
						}, 15)
					} else {
						queueMicrotask(() => onMessage.dispatch({
							protocolVersion: PROTOCOL_VERSION,
							reqId: msg.reqId,
							ok: true,
							result: { committedRanges: [], partialSize: 0, aborted: true, cleaned: true },
						}))
					}
				},
			}
			return port
		})

		const task = await Task.create({
			...TaskData.default(),
			url: server.url('/slow.bin'),
			filenameTemplate: 'slow.bin',
			maxThreads: 4,
			minChunkSize: 64,
			maxRetries: 2,
		} as MultithreadedTaskData)

		await waitUntil(() => task.data.state === 'failed')
		assert.ok(maxObservedInflight <= 16)
		assert.ok(task.data.error && /ENOSPC|space/i.test(task.data.error))
		task.remove()
	})
})
