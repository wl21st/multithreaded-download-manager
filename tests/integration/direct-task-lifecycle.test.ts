import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { webextEnv, recorded, MockWebExtEvent, MockNativePort, createRealNativeHostPort } from '../helpers/webext-env.js'
import { RangeServer, makeTestPayload } from '../helpers/range-server.js'
import { TaskData, MultithreadedTaskData } from '../../src/common/task-data.js'
import { MAX_WRITE_CHUNK_BYTES, nativeHostClient, PROTOCOL_VERSION } from '../../src/background/native-host-client.js'
import { DownloadHistory } from '../../src/background/download-history.js'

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

	it('downloads directly to disk without browser.downloads and preserves completed file on reload and remove()', async () => {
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

	it('keeps a removed task downloaded in history when its file was published before removal', async () => {
		webextEnv.enableRealNativeHostBridge(true)
		const destDir = mkTmp()
		await webextEnv.setStorage({
			destinationMode: 'explicitFolder',
			destinationPath: destDir,
			destinationSubfolder: '',
		})

		const payload = makeTestPayload(64 * 1024)
		server.setRoute('/removed-late.bin', { data: payload, acceptRanges: true, chunkSize: 4096 })

		const task = await Task.create({
			...TaskData.default(),
			url: server.url('/removed-late.bin'),
			filenameTemplate: 'removed-late.bin',
			maxThreads: 4,
			minChunkSize: 1,
			maxRetries: 1,
		} as MultithreadedTaskData)

		const storage = (Task as any).storage
		const realSetCommitted = storage.setCommitted.bind(storage)
		let commitHeld = false
		let releaseCommit!: () => void
		const gate = new Promise<void>(resolve => { releaseCommit = resolve })
		storage.setCommitted = async (key: unknown, value: { state?: string }) => {
			if (value?.state === 'completed') {
				commitHeld = true
				await gate
			}
			return realSetCommitted(key, value)
		}
		try {
			await waitUntil(() => commitHeld)
			const historyId = task.data.historyId
			assert.notEqual(historyId, undefined)
			task.remove()
			releaseCommit()
			await waitUntil(() => task.data.state === 'completed')
			await (task as any).historySyncPromise

			assert.ok(task.data.completedFilePath)
			assert.deepEqual(new Uint8Array(fs.readFileSync(task.data.completedFilePath!)), payload)
			assert.equal((await DownloadHistory.getEntry(historyId!))?.status, 'downloaded')
		} finally {
			storage.setCommitted = realSetCommitted
			releaseCommit()
		}
	})

	it('resumes from its last checkpoint after a checkpoint times out during pause', { timeout: 150000 }, async () => {
		webextEnv.enableRealNativeHostBridge(true)
		const destDir = mkTmp()
		await webextEnv.setStorage({
			destinationMode: 'explicitFolder',
			destinationPath: destDir,
			destinationSubfolder: '',
		})

		const payload = makeTestPayload(1024 * 1024)
		server.setRoute('/timed-out-checkpoint.bin', {
			data: payload,
			acceptRanges: true,
			chunkSize: 4096,
			chunkDelayMs: 20,
		})

		let stallNextCheckpoint = false
		webextEnv.setConnectNativeHandler(app => {
			const port = createRealNativeHostPort(app)
			const post = port.postMessage.bind(port)
			port.postMessage = (msg: any) => {
				if (stallNextCheckpoint && msg.command === 'checkpoint') return
				post(msg)
			}
			return port
		})

		const task = await Task.create({
			...TaskData.default(),
			url: server.url('/timed-out-checkpoint.bin'),
			filenameTemplate: 'timed-out-checkpoint.bin',
			maxThreads: 2,
			minChunkSize: 1,
			maxRetries: 1,
		} as MultithreadedTaskData)
		await waitUntil(() => task.data.totalSize === payload.length && (task as any).currentSize >= 256 * 1024, 30000)
		await (task as any).getDirectStorage().persist(task.data.totalSize, false)

		stallNextCheckpoint = true
		task.pause()
		await waitUntil(() => task.data.state === 'failed', 60000)
		assert.match(String(task.data.error), /stopped responding|connection closed/)
		stallNextCheckpoint = false

		const requestsBeforeRestart = server.requests.length
		const restarted = await Task.create({ ...task.data }, task.id)
		void restarted.start()
		await waitUntil(() => restarted.data.state === 'completed', 30000)

		assert.deepEqual(new Uint8Array(fs.readFileSync(restarted.data.completedFilePath!)), payload)
		const resumedRanges = server.requests.slice(requestsBeforeRestart)
			.map(request => request.headers.range)
			.filter((range): range is string => typeof range === 'string')
		assert.ok(resumedRanges.length > 0, 'the restarted task must request bytes from the server')
		assert.notEqual(resumedRanges[0], 'bytes=0-', 'the restarted task must not start over from byte 0')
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

	it('coalesces concurrent Start calls and bounds queued writes while the helper is stalled', async () => {
		const size = 24 * 1024 * 1024
		const destDir = mkTmp()
		server.setRoute('/stalled-helper.bin', {
			data: new Uint8Array(size), acceptRanges: false, chunkSize: 64 * 1024, chunkDelayMs: 1,
		})
		await webextEnv.setStorage({ destinationMode: 'explicitFolder', destinationPath: destDir })
		let opens = 0
		let writes = 0
		let releaseOpen = () => { }
		webextEnv.setConnectNativeHandler(() => {
			const onMessage = new MockWebExtEvent<(msg: any) => void>()
			return {
				name: 'multithreaded_download_manager_host', onMessage, disconnect() { },
				onDisconnect: new MockWebExtEvent<(port: MockNativePort) => void>(),
				postMessage(msg: any) {
					const respond = (result: unknown) => queueMicrotask(() => onMessage.dispatch({
						protocolVersion: PROTOCOL_VERSION, reqId: msg.reqId, ok: true, result,
					}))
					switch (msg.command) {
						case 'validateDestination':
							respond({ realRoot: destDir, rootPath: destDir, baseRoot: destDir, deviceId: '1' })
							break
						case 'openTask':
							opens++
							releaseOpen = () => respond({ committedRanges: [], partialSize: 0 })
							break
						case 'writeChunk':
							writes++
							break // Leave the first frame pending until the test disconnects.
						default:
							respond({ committedRanges: [], partialSize: 0 })
					}
				},
			}
		})
		const task = await Task.create({
			...TaskData.default(), state: 'paused', url: server.url('/stalled-helper.bin'), maxThreads: 1,
		} as MultithreadedTaskData)
		const firstStart = task.start()
		await waitUntil(() => opens === 1)
		void task.start()
		await new Promise(resolve => setTimeout(resolve, 20))
		assert.equal(opens, 1)
		releaseOpen()
		await firstStart
		const queueLimit = 4 * 1024 * 1024
		await waitUntil(() => (task as any).currentSize >= queueLimit)
		await new Promise(resolve => setTimeout(resolve, 100))
		assert.equal(server.requests.length, 1)
		assert.equal(writes, 1)
		assert.equal((task as any).currentSize, queueLimit)

		task.remove()
		const resetTask = await Task.create({
			...TaskData.default(), state: 'paused', url: server.url('/stalled-helper.bin'), maxThreads: 1,
		} as MultithreadedTaskData)
		const cancelledStart = resetTask.start()
		await waitUntil(() => opens === 2)
		resetTask.reset()
		releaseOpen()
		await cancelledStart
		assert.equal(resetTask.data.state, 'paused')
		assert.equal(resetTask.data.destination, undefined)
		assert.equal(server.requests.length, 1)
	})

	it('discards pause-drain progress when reset happens during a write', async () => {
		webextEnv.enableRealNativeHostBridge(true)
		await webextEnv.setStorage({ destinationMode: 'explicitFolder', destinationPath: mkTmp() })
		const payload = makeTestPayload(1024 * 1024)
		server.setRoute('/reset-drain.bin', {
			onRequest(_req, res) {
				res.writeHead(200, { 'Content-Length': payload.length, 'Accept-Ranges': 'bytes' })
				res.write(payload.subarray(0, 32 * 1024))
				return true
			},
		})

		let releaseWrite!: () => void
		const writeGate = new Promise<void>(resolve => { releaseWrite = resolve })
		let writeStarted = false
		const originalWrite = nativeHostClient.writeChunk
		nativeHostClient.writeChunk = async function (params) {
			writeStarted = true
			await writeGate
			return originalWrite.call(this, params)
		}
		try {
			const task = await Task.create({
				...TaskData.default(), state: 'paused', url: server.url('/reset-drain.bin'),
				filenameTemplate: 'reset-drain.bin', maxThreads: 1,
			} as MultithreadedTaskData)
			await task.start()
			await waitUntil(() => [...(task as any).connections.keys()].some(conn => conn.bufferedBytes > 0))
			task.pause()
			await waitUntil(() => writeStarted)
			task.reset()
			releaseWrite()
			await (task as any).flushBeforeRemove.sync(() => { })
			assert.equal((task as any).currentSize, 0)

			server.setRoute('/reset-drain.bin', { data: payload })
			await task.start()
			await waitUntil(() => task.data.state === 'completed' || task.data.state === 'failed')
			assert.equal(task.data.state, 'completed', task.data.error ?? undefined)
			assert.deepEqual(new Uint8Array(fs.readFileSync(task.data.completedFilePath!)), payload)
		} finally {
			releaseWrite()
			nativeHostClient.writeChunk = originalWrite
		}
	})

	it('keeps a slow range flush scheduled when a faster range fills a frame', async () => {
		webextEnv.enableRealNativeHostBridge(true)
		await webextEnv.setStorage({ destinationMode: 'explicitFolder', destinationPath: mkTmp() })
		const frameSize = MAX_WRITE_CHUNK_BYTES
		const payload = makeTestPayload(4 * frameSize)
		let sendSlow!: () => void
		let sendFast!: () => void
		let finishSlow!: () => void
		let finishFast!: () => void
		let closedRanges = 0
		server.setRoute('/mixed-speeds.bin', {
			onRequest(req, res) {
				const range = /^bytes=(\d+)-(\d+)$/.exec(String(req.headers.range))
				if (!range) {
					res.writeHead(200, { 'Content-Length': payload.length, 'Accept-Ranges': 'bytes' })
					res.flushHeaders()
					return true
				}
				const start = Number(range[1])
				const end = Number(range[2]) + 1
				res.writeHead(206, {
					'Content-Range': `bytes ${start}-${end - 1}/${payload.length}`,
				})
				res.flushHeaders()
				res.on('close', () => { closedRanges++ })
				if (start) {
					sendFast = () => res.write(payload.subarray(start, start + frameSize))
					finishFast = () => res.write(payload.subarray(start + frameSize, end))
				} else {
					sendSlow = () => res.write(payload.subarray(0, 8 * 1024))
					finishSlow = () => res.write(payload.subarray(8 * 1024, end))
				}
				return true
			},
		})
		const task = await Task.create({
			...TaskData.default(), state: 'paused', url: server.url('/mixed-speeds.bin'), maxThreads: 2,
			minChunkSize: 1,
		} as MultithreadedTaskData)
		await task.start()
		await waitUntil(() => Boolean(sendSlow) && Boolean(sendFast))
		const slow = (task as any).connections.keys().next().value
		const connectedAt = slow.lastTransferTime
		sendSlow()
		await waitUntil(() => slow.bufferedBytes > 0)
		const timer = (task as any).directWritePump.coalesceTimer
		assert.ok(timer)

		sendFast()
		const firstChunk = (task as any).firstChunk
		await waitUntil(() => firstChunk.next.currentSize >= frameSize)
		if (!firstChunk.currentSize) assert.equal((task as any).directWritePump.coalesceTimer, timer)
		assert.ok(slow.lastTransferTime > connectedAt)
		await waitUntil(() => firstChunk.currentSize === 8 * 1024)
		// Leave both responses open after their final assigned byte.
		finishSlow()
		finishFast()
		await waitUntil(() => closedRanges === 2 && task.data.state === 'completed')
		assert.deepEqual(new Uint8Array(fs.readFileSync(task.data.completedFilePath!)), payload)
	})

	it('handles checksum mismatch and finalization failure recoverably and retries finalization after filename edit', async () => {
		webextEnv.enableRealNativeHostBridge(true)
		const destDir = mkTmp()
		await webextEnv.setStorage({
			destinationMode: 'explicitFolder',
			destinationPath: destDir,
			destinationSubfolder: '',
		})

		const payload = makeTestPayload(32 * 1024)
		const validSha256 = createHash('sha256').update(payload).digest('hex')
		server.setRoute('/bad-hash.bin', { data: payload, acceptRanges: true, chunkSize: 8192 })

		// (a) Checksum mismatch retains .part/.meta.json and fails task without completing
		const badHashTask = await Task.create({
			...TaskData.default(),
			url: server.url('/bad-hash.bin'),
			filenameTemplate: 'bad-hash.bin',
			maxThreads: 2,
			minChunkSize: 8,
			checksum: '0'.repeat(64),
		} as MultithreadedTaskData)

		await waitUntil(() => badHashTask.data.state === 'failed')
		assert.equal(badHashTask.data.completedFilePath, undefined)
		const badPart = path.join(badHashTask.data.destination!.realRoot!, badHashTask.data.destination!.partialRelPath)
		const badMeta = path.join(badHashTask.data.destination!.realRoot!, badHashTask.data.destination!.metaRelPath)
		assert.equal(fs.existsSync(badPart), true)
		assert.equal(fs.existsSync(badMeta), true)
		badHashTask.remove()

		// (b) Finalization failure on a conflicting non-dir parent path keeps finalizationReady and retries cleanly
		server.setRoute('/retry-finalize.bin', { data: payload, acceptRanges: true, chunkSize: 8192 })
		fs.writeFileSync(path.join(destDir, 'conflict-dir'), 'not-a-directory', 'utf8')

		const retryTask = await Task.create({
			...TaskData.default(),
			url: server.url('/retry-finalize.bin'),
			filenameTemplate: 'conflict-dir/payload.bin',
			maxThreads: 2,
			minChunkSize: 8,
			checksum: validSha256,
		} as MultithreadedTaskData)

		await waitUntil(() => retryTask.data.state === 'failed')
		assert.equal(retryTask.data.finalizationReady, true)
		assert.equal(retryTask.data.completedFilePath, undefined)
		const retryPart = path.join(retryTask.data.destination!.realRoot!, retryTask.data.destination!.partialRelPath)
		const retryMeta = path.join(retryTask.data.destination!.realRoot!, retryTask.data.destination!.metaRelPath)
		assert.equal(fs.existsSync(retryPart), true)
		assert.equal(fs.existsSync(retryMeta), true)

		const requestsBeforeRetry = server.requests.length
		retryTask.editData({ filenameTemplate: 'recovered-final.bin' })
		retryTask.start()

		await waitUntil(() => retryTask.data.state === 'completed')
		assert.equal(server.requests.length, requestsBeforeRetry, 'Finalization retry must not re-download payload')
		assert.ok(retryTask.data.completedFilePath)
		assert.deepEqual(new Uint8Array(fs.readFileSync(retryTask.data.completedFilePath!)), payload)
		retryTask.remove()
	})

	it('handles mid-transfer VOLUME_UNAVAILABLE cleanly and requires destination revalidation on resume', async () => {
		const payload = makeTestPayload(1024 * 1024)
		server.setRoute('/volume-drop.bin', { data: payload, acceptRanges: true, chunkSize: 32 * 1024 })
		const destDir = mkTmp()
		await webextEnv.setStorage({
			destinationMode: 'explicitFolder',
			destinationPath: destDir,
			destinationSubfolder: '',
		})

		let volumeAvailable = true
		let writeCount = 0
		let validateCallsOnResume = 0
		const buffer = new Uint8Array(payload.length)
		let committedRanges: [number, number][] = []

		function mergeRange(offset: number, len: number) {
			committedRanges.push([offset, len])
			committedRanges.sort((a, b) => a[0] - b[0])
			const merged: [number, number][] = []
			for (const [s, l] of committedRanges) {
				const last = merged[merged.length - 1]
				if (last && s <= last[0] + last[1]) {
					last[1] = Math.max(last[0] + last[1], s + l) - last[0]
				} else {
					merged.push([s, l])
				}
			}
			committedRanges = merged
		}

		webextEnv.setConnectNativeHandler(() => {
			const onMessage = new MockWebExtEvent<(msg: any) => void>()
			const onDisconnect = new MockWebExtEvent<(port: MockNativePort) => void>()
			const port: MockNativePort = {
				name: 'multithreaded_download_manager_host',
				onMessage,
				onDisconnect,
				disconnect() {},
				postMessage(msg: any) {
					queueMicrotask(() => {
						if (msg.command === 'validateDestination') {
							if (writeCount > 0) validateCallsOnResume++
							if (!volumeAvailable) {
								onMessage.dispatch({
									protocolVersion: PROTOCOL_VERSION,
									reqId: msg.reqId,
									ok: false,
									error: { code: 'VOLUME_UNAVAILABLE', message: 'External volume disconnected' },
								})
								return
							}
							onMessage.dispatch({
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
							})
						} else if (msg.command === 'openTask') {
							onMessage.dispatch({
								protocolVersion: PROTOCOL_VERSION,
								reqId: msg.reqId,
								ok: true,
								result: {
									taskUuid: msg.params.taskUuid,
									realRoot: destDir,
									deviceId: '1',
									partialPath: path.join(destDir, '.mdm-partial', `${msg.params.taskUuid}.part`),
									metaPath: path.join(destDir, '.mdm-partial', `${msg.params.taskUuid}.meta.json`),
									committedRanges: msg.params.isResume ? committedRanges.map(r => [...r]) : [],
									partialSize: msg.params.isResume ? payload.length : 0,
								},
							})
						} else if (msg.command === 'writeChunk') {
							writeCount++
							if (writeCount === 2) {
								volumeAvailable = false
							}
							if (!volumeAvailable) {
								onMessage.dispatch({
									protocolVersion: PROTOCOL_VERSION,
									reqId: msg.reqId,
									ok: false,
									error: { code: 'VOLUME_UNAVAILABLE', message: 'External volume disconnected' },
								})
								return
							}
							const bytes = Buffer.from(msg.params.dataBase64, 'base64')
							buffer.set(bytes, msg.params.offset)
							mergeRange(msg.params.offset, bytes.length)
							onMessage.dispatch({
								protocolVersion: PROTOCOL_VERSION,
								reqId: msg.reqId,
								ok: true,
								result: { bytesWritten: bytes.length },
							})
						} else if (msg.command === 'finalizeTask') {
							const outPath = path.join(destDir, msg.params.relativeTargetPath)
							fs.writeFileSync(outPath, buffer)
							onMessage.dispatch({
								protocolVersion: PROTOCOL_VERSION,
								reqId: msg.reqId,
								ok: true,
								result: {
									completedFilePath: outPath,
									finalRelativePath: msg.params.relativeTargetPath,
									size: payload.length,
								},
							})
						} else {
							onMessage.dispatch({
								protocolVersion: PROTOCOL_VERSION,
								reqId: msg.reqId,
								ok: true,
								result: { committedRanges: committedRanges.map(r => [...r]), partialSize: payload.length, aborted: true, cleaned: true },
							})
						}
					})
				},
			}
			return port
		})

		const task = await Task.create({
			...TaskData.default(),
			url: server.url('/volume-drop.bin'),
			filenameTemplate: 'volume-drop.bin',
			maxThreads: 1,
			minChunkSize: 64,
			maxRetries: 1,
		} as MultithreadedTaskData)

		await waitUntil(() => task.data.state === 'failed')
		assert.ok(task.data.destination)
		assert.ok(task.data.error && /volume|unavailable|disconnected/i.test(task.data.error))

		// Resume attempt while volume is still unavailable must fail validation with 0 HTTP requests
		const reqsWhileOffline = server.requests.length
		await task.start()
		await waitUntil(() => task.data.state === 'failed')
		assert.equal(server.requests.length, reqsWhileOffline)
		assert.ok(validateCallsOnResume >= 1)

		// Volume remounted -> resume revalidates original destination and completes intact
		volumeAvailable = true
		await task.start()
		await waitUntil(() => task.data.state === 'completed')
		assert.deepEqual(new Uint8Array(fs.readFileSync(task.data.completedFilePath!)), payload)
		task.remove()
	})
})
