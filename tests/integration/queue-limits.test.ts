import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import * as http from 'node:http'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { webextEnv, recorded, MockWebExtEvent, MockNativePort } from '../helpers/webext-env.js'
import { RangeServer, makeTestPayload } from '../helpers/range-server.js'
import { SimpleStorage } from '../../src/util/storage.js'
import { Deferred } from '../../src/util/promise.js'
import { TaskData, MultithreadedTaskData } from '../../src/common/task-data.js'
import { handleWebpageMenuAction } from '../../src/background/webpage-menu.js'
import { nativeHostClient, PROTOCOL_VERSION } from '../../src/background/native-host-client.js'
import { SiteHandlerInvoker } from '../../src/background/site-handler.js'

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

async function startMultiHostServer() {
	const requests: { host: string; url: string }[] = []
	const routes = new Map<string, (req: http.IncomingMessage, res: http.ServerResponse) => void>()

	const server = http.createServer((req, res) => {
		const hostHeader = String(req.headers.host || '')
		const url = req.url || '/'
		requests.push({ host: hostHeader, url })
		const handler = routes.get(url)
		if (typeof handler !== 'function') {
			res.writeHead(404)
			res.end('Not found')
			return
		}
		handler(req, res)
	})

	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
	const addr = server.address() as { port: number }
	return {
		port: addr.port,
		requests,
		routes,
		url(host: string, pathname: string) {
			return `http://${host}:${addr.port}${pathname}`
		},
		clear() {
			requests.length = 0
			routes.clear()
		},
		close() {
			return new Promise<void>((resolve, reject) => {
				server.close(err => err ? reject(err) : resolve())
			})
		},
	}
}

describe('Background queue limits & lifecycle integration', () => {
	const rangeServer = new RangeServer()
	let multiServer!: Awaited<ReturnType<typeof startMultiHostServer>>
	const tempDirs: string[] = []
	let Task!: typeof import('../../src/background/task.js').Task
	let MultithreadedTask!: typeof import('../../src/background/multithreaded-task.js').MultithreadedTask
	let backgroundRemote!: typeof import('../../src/common/common.js').backgroundRemote

	function mkTmp(prefix = 'mdm-qlimits-') {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
		tempDirs.push(dir)
		return dir
	}

	before(async () => {
		await rangeServer.start()
		multiServer = await startMultiHostServer()
		webextEnv.enableRealNativeHostBridge(true)
		await webextEnv.setStorage({
			simultaneousTasks: 4,
			hostDownloadLimits: [],
			removeCompletedTasksOnStart: false,
			removeFailedTasksOnStart: false,
			newTaskAtTop: true,
			destinationMode: 'explicitFolder',
			destinationPath: mkTmp(),
			destinationSubfolder: '',
		})

		await import('../../src/background/background.js')
		Task = (await import('../../src/background/task.js')).Task
		MultithreadedTask = (await import('../../src/background/multithreaded-task.js')).MultithreadedTask
		backgroundRemote = (await import('../../src/common/common.js')).backgroundRemote
		await MultithreadedTask.initialization
	})

	afterEach(async () => {
		for (const t of [...(Task as any).list]) {
			t.remove()
		}
		await new Promise(r => setTimeout(r, 30))
		nativeHostClient.disconnect()
		webextEnv.enableRealNativeHostBridge(true)
		webextEnv.setConnectNativeHandler(undefined)
		webextEnv.setDownloadHandler(undefined)
		webextEnv.resetRecorded()
		rangeServer.clearRoutes()
		multiServer.clear()
		await webextEnv.setStorage({
			simultaneousTasks: 4,
			hostDownloadLimits: [],
			destinationMode: 'explicitFolder',
			destinationPath: mkTmp(),
			destinationSubfolder: '',
		})
	})

	after(async () => {
		await webextEnv.closeRealNativeHosts()
		await rangeServer.close()
		await multiServer.close()
		webextEnv.enableWebRequestFetchBridge(false)
		while (tempDirs.length) {
			fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
		}
	})

	it('queues webpage-menu download behind full host with zero requests or destination setup and resolves competing Start for final slot (3.1)', async () => {
		const destDir = mkTmp()
		let openCallsForQueued = 0
		const openResolvers: (() => void)[] = []

		webextEnv.setConnectNativeHandler(() => {
			const onMessage = new MockWebExtEvent<(msg: any) => void>()
			const onDisconnect = new MockWebExtEvent<(port: MockNativePort) => void>()
			return {
				name: 'multithreaded_download_manager_host',
				onMessage,
				onDisconnect,
				disconnect() { },
				postMessage(msg: any) {
					const replyOk = (result: unknown) => queueMicrotask(() => onMessage.dispatch({
						protocolVersion: PROTOCOL_VERSION, reqId: msg.reqId, ok: true, result,
					}))
					if (msg.command === 'validateDestination') {
						replyOk({ valid: true, mode: 'explicitFolder', source: 'explicit', baseRoot: destDir, rootPath: destDir, realRoot: destDir, deviceId: '1' })
					} else if (msg.command === 'openTask') {
						if (msg.params.taskId > 1) openCallsForQueued++
						openResolvers.push(() => replyOk({ committedRanges: [], partialSize: 0 }))
					} else if (msg.command === 'writeChunk') {
						replyOk({ bytesWritten: Buffer.from(msg.params.dataBase64, 'base64').length })
					} else if (msg.command === 'finalizeTask') {
						const out = path.join(destDir, msg.params.relativeTargetPath)
						fs.mkdirSync(path.dirname(out), { recursive: true })
						fs.writeFileSync(out, new Uint8Array(msg.params.expectedTotalSize))
						replyOk({ completedFilePath: out, finalRelativePath: msg.params.relativeTargetPath, size: msg.params.expectedTotalSize })
					} else {
						replyOk({ committedRanges: [], partialSize: 0, aborted: true, cleaned: true })
					}
				},
			}
		})

		await webextEnv.setStorage({
			simultaneousTasks: 2,
			hostDownloadLimits: [{ host: 'localhost', limit: 1 }],
		})

		const payload = makeTestPayload(1024)
		multiServer.routes.set('/a1.bin', (_req, res) => {
			res.writeHead(200, { 'Content-Length': String(payload.length), 'Accept-Ranges': 'none' })
			res.end(payload)
		})
		multiServer.routes.set('/a2-menu.bin', (_req, res) => {
			res.writeHead(200, { 'Content-Length': String(payload.length), 'Accept-Ranges': 'none' })
			res.end(payload)
		})
		multiServer.routes.set('/b1.bin', (_req, res) => {
			res.writeHead(200, { 'Content-Length': String(payload.length), 'Accept-Ranges': 'none' })
			res.end(payload)
		})
		multiServer.routes.set('/b2.bin', (_req, res) => {
			res.writeHead(200, { 'Content-Length': String(payload.length), 'Accept-Ranges': 'none' })
			res.end(payload)
		})

		// Task 1 occupies localhost (1/1) and global (1/2), stalled in openTask
		const t1 = await Task.create({
			...TaskData.default(),
			url: multiServer.url('localhost', '/a1.bin'),
			filenameTemplate: 'a1.bin',
			maxThreads: 1,
		} as MultithreadedTaskData)
		await waitUntil(() => openResolvers.length === 1)

		// Webpage menu Download now for same host localhost -> must queue with 0 requests and 0 destination setup
		const menuOutcome = await handleWebpageMenuAction(
			'download',
			{ linkUrl: multiServer.url('localhost', '/a2-menu.bin') },
			{ id: 1, url: 'https://ref.example/index.html' },
			{
				openPanelIn: async () => { },
				openPopupWindow: async () => { },
				createTask: data => Task.createAdmittedBatch([data]).then(results => results[0]),
				getURL: p => `moz-extension://test-id${p}`,
			}
		)
		assert.equal(menuOutcome.outcome, 'task-created')
		const menuTask = Task.get((menuOutcome as any).task.taskId)!
		assert.equal(menuTask.data.state, 'queued')
		assert.equal(openCallsForQueued, 0)
		assert.equal(multiServer.requests.filter(r => r.url === '/a2-menu.bin').length, 0)

		// Competing paused tasks on 127.0.0.1 racing for the 1 remaining global slot
		const b1 = await Task.create({
			...TaskData.default(),
			url: multiServer.url('127.0.0.1', '/b1.bin'),
			filenameTemplate: 'b1.bin',
			state: 'paused',
			maxThreads: 1,
		} as MultithreadedTaskData)
		const b2 = await Task.create({
			...TaskData.default(),
			url: multiServer.url('127.0.0.1', '/b2.bin'),
			filenameTemplate: 'b2.bin',
			state: 'paused',
			maxThreads: 1,
		} as MultithreadedTaskData)

		void b1.start()
		void b2.start()
		await waitUntil(() => openResolvers.length === 2)
		assert.equal(b1.data.state, 'downloading')
		assert.equal(b2.data.state, 'queued')
		assert.equal(menuTask.data.state, 'queued')

		// Release all openTask resolvers and wait for completion
		while (openResolvers.length) openResolvers.shift()!()
		const drainOpens = setInterval(() => {
			while (openResolvers.length) openResolvers.shift()!()
		}, 10)
		try {
			await waitUntil(() => t1.data.state === 'completed' && menuTask.data.state === 'completed' && b1.data.state === 'completed' && b2.data.state === 'completed')
		} finally {
			clearInterval(drainOpens)
		}
	})

	it('holds both global and host slots through Saving for DirectFile, save-only recovery, and legacy export, and releases after cleanup (3.2)', async () => {
		const destDir = mkTmp()
		const finalizeResolvers: (() => void)[] = []
		let holdFinalize = true

		webextEnv.setConnectNativeHandler(() => {
			const onMessage = new MockWebExtEvent<(msg: any) => void>()
			const onDisconnect = new MockWebExtEvent<(port: MockNativePort) => void>()
			return {
				name: 'multithreaded_download_manager_host',
				onMessage,
				onDisconnect,
				disconnect() { },
				postMessage(msg: any) {
					const replyOk = (result: unknown) => queueMicrotask(() => onMessage.dispatch({
						protocolVersion: PROTOCOL_VERSION, reqId: msg.reqId, ok: true, result,
					}))
					if (msg.command === 'validateDestination') {
						replyOk({ valid: true, mode: 'explicitFolder', source: 'explicit', baseRoot: destDir, rootPath: destDir, realRoot: destDir, deviceId: '1' })
					} else if (msg.command === 'openTask') {
						replyOk({ committedRanges: [], partialSize: 0 })
					} else if (msg.command === 'writeChunk') {
						replyOk({ bytesWritten: Buffer.from(msg.params.dataBase64, 'base64').length })
					} else if (msg.command === 'finalizeTask') {
						const complete = () => {
							const out = path.join(destDir, msg.params.relativeTargetPath)
							fs.mkdirSync(path.dirname(out), { recursive: true })
							fs.writeFileSync(out, new Uint8Array(msg.params.expectedTotalSize))
							replyOk({ completedFilePath: out, finalRelativePath: msg.params.relativeTargetPath, size: msg.params.expectedTotalSize })
						}
						if (holdFinalize) {
							finalizeResolvers.push(complete)
						} else {
							complete()
						}
					} else {
						replyOk({ committedRanges: [], partialSize: 0, aborted: true, cleaned: true })
					}
				},
			}
		})

		await webextEnv.setStorage({
			simultaneousTasks: 2,
			hostDownloadLimits: [{ host: 'localhost', limit: 1 }],
		})

		const payload = makeTestPayload(1024)
		for (const p of ['/hold1.bin', '/hold2.bin', '/other.bin']) {
			multiServer.routes.set(p, (_req, res) => {
				res.writeHead(200, { 'Content-Length': String(payload.length), 'Accept-Ranges': 'none' })
				res.end(payload)
			})
		}

		// 1) DirectFile task enters Saving and is held -> blocks same-host task
		const t1 = await Task.create({
			...TaskData.default(),
			url: multiServer.url('localhost', '/hold1.bin'),
			filenameTemplate: 'hold1.bin',
			maxThreads: 1,
		} as MultithreadedTaskData)
		await waitUntil(() => t1.data.state === 'saving' && finalizeResolvers.length === 1)

		const t2SameHost = await Task.create({
			...TaskData.default(),
			url: multiServer.url('localhost', '/hold2.bin'),
			filenameTemplate: 'hold2.bin',
			maxThreads: 1,
		} as MultithreadedTaskData)
		assert.equal(t2SameHost.data.state, 'queued')
		assert.equal(multiServer.requests.filter(r => r.url === '/hold2.bin').length, 0)

		// Another host CAN take the 2nd global slot while t1 is Saving
		const t3OtherHost = await Task.create({
			...TaskData.default(),
			url: multiServer.url('127.0.0.1', '/other.bin'),
			filenameTemplate: 'other.bin',
			maxThreads: 1,
		} as MultithreadedTaskData)
		await waitUntil(() => t3OtherHost.data.state === 'saving' && finalizeResolvers.length === 2)

		// Now global is 2/2 (both in Saving); a 3rd host waits
		multiServer.routes.set('/third.bin', (_req, res) => {
			res.writeHead(200, { 'Content-Length': String(payload.length), 'Accept-Ranges': 'none' })
			res.end(payload)
		})
		const t4 = await Task.create({
			...TaskData.default(),
			url: multiServer.url('127.0.0.1', '/third.bin'),
			filenameTemplate: 'third.bin',
			maxThreads: 1,
		} as MultithreadedTaskData)
		assert.equal(t4.data.state, 'queued')

		// Complete t1 (localhost): frees localhost (0/1) & global (1/2) -> oldest eligible t2SameHost starts!
		holdFinalize = false
		finalizeResolvers.shift()!()
		await waitUntil(() => t1.data.state === 'completed')
		await waitUntil(() => t2SameHost.data.state === 'completed')
		// Complete t3 -> t4 starts and completes
		finalizeResolvers.shift()!()
		await waitUntil(() => t4.data.state === 'completed')

		// 2) Save-only recovery & explicitly requested legacy export go through the scheduler
		await webextEnv.setStorage({
			simultaneousTasks: 1,
			hostDownloadLimits: [],
		})
		rangeServer.setRoute('/save-recovery.bin', { data: payload, acceptRanges: false })
		webextEnv.setDownloadHandler(() => { throw new Error('Disk full') })
		const saveRec = await Task.create({
			...TaskData.default(),
			url: rangeServer.url('/save-recovery.bin'),
			filenameTemplate: 'save-recovery.bin',
			storageAPI: 'SegmentedFile',
			maxThreads: 1,
			maxRetries: 0,
		} as MultithreadedTaskData)
		await waitUntil(() => saveRec.data.state === 'failed')
		assert.equal(saveRec.data.finalizationReady, true)

		// Seed a legacy pending export task too
		const segDb = await SimpleStorage.create('segments')
		await segDb.set([950, 0], new Blob([payload]))
		segDb.close()
		const legacyExport = await Task.create({
			...TaskData.default(),
			url: 'https://legacy.example/export.bin',
			filenameTemplate: 'export.bin',
			storageAPI: 'SegmentedFile',
			totalSize: payload.length,
			canResume: false,
			finalizationReady: true,
			legacyTransitionState: 'pending',
			state: 'failed',
		} as MultithreadedTaskData, 950)

		// Hold the single global slot with an HTTP response the test releases explicitly.
		let respondToBlocker: (() => void) | undefined
		multiServer.routes.set('/save-slot-blocker.bin', (_req, res) => {
			respondToBlocker = () => {
				res.writeHead(200, { 'Content-Length': String(payload.length), 'Accept-Ranges': 'none' })
				res.end(payload)
			}
		})
		let browserDlId = 700
		const pendingBrowserDls: number[] = []
		webextEnv.setDownloadHandler(() => {
			const id = ++browserDlId
			pendingBrowserDls.push(id)
			return id
		})

		const blocker = await Task.create({
			...TaskData.default(),
			url: multiServer.url('127.0.0.1', '/save-slot-blocker.bin'),
			filenameTemplate: 'save-slot-blocker.bin',
			storageAPI: 'SegmentedFile',
			maxThreads: 1,
		} as MultithreadedTaskData)
		await waitUntil(() => respondToBlocker !== undefined)
		assert.equal(blocker.data.state, 'downloading')

		// Start save-only recovery AND explicit legacy export while blocker holds the slot
		const dlCallsBefore = recorded.downloadCalls.length
		const saveRecReqsBefore = rangeServer.requests.filter(r => r.url === '/save-recovery.bin').length
		void saveRec.start()
		const legacyPromise = backgroundRemote.finishLegacyExport(legacyExport.id)
		assert.equal(saveRec.data.state, 'queued')
		assert.equal(legacyExport.data.state, 'queued')
		assert.equal(recorded.downloadCalls.length, dlCallsBefore)

		// Blocker enters Saving (browser download pending) -> saveRec MUST STILL WAIT!
		respondToBlocker!()
		await waitUntil(() => blocker.data.state === 'saving' && pendingBrowserDls.length === 1)
		await new Promise(r => setTimeout(r, 30))
		assert.equal(saveRec.data.state, 'queued')
		assert.equal(recorded.downloadCalls.length, dlCallsBefore + 1)

		// Complete blocker's browser download -> saveRec enters Saving -> completes -> legacyExport runs & completes
		webextEnv.events.downloadsOnChanged.dispatch({ id: pendingBrowserDls[0], state: { current: 'complete' } })
		await waitUntil(() => blocker.data.state === 'completed')
		await waitUntil(() => saveRec.data.state === 'saving' && pendingBrowserDls.length === 2)
		assert.equal(legacyExport.data.state, 'queued')

		webextEnv.events.downloadsOnChanged.dispatch({ id: pendingBrowserDls[1], state: { current: 'complete' } })
		await waitUntil(() => saveRec.data.state === 'completed')
		assert.equal(rangeServer.requests.filter(r => r.url === '/save-recovery.bin').length, saveRecReqsBefore)

		await waitUntil(() => legacyExport.data.state === 'saving' && pendingBrowserDls.length === 3)
		webextEnv.events.downloadsOnChanged.dispatch({ id: pendingBrowserDls[2], state: { current: 'complete' } })
		const legacyRes = await legacyPromise
		assert.equal(legacyRes.ok, true)
		assert.equal(legacyExport.data.state, 'completed')
	})

	it('releases capacity on pause, remove, reset, startup failure, and save failure, and blocks late callbacks from releasing a later attempt (3.2)', async () => {
		const destDir = mkTmp()
		let openMode: 'stall' | 'fail' | 'ok' = 'stall'
		let openResolvers: (() => void)[] = []
		let abortResolvers: (() => void)[] = []

		webextEnv.setConnectNativeHandler(() => {
			const onMessage = new MockWebExtEvent<(msg: any) => void>()
			const onDisconnect = new MockWebExtEvent<(port: MockNativePort) => void>()
			return {
				name: 'multithreaded_download_manager_host',
				onMessage,
				onDisconnect,
				disconnect() { },
				postMessage(msg: any) {
					const reply = (ok: boolean, payload: unknown) => queueMicrotask(() => onMessage.dispatch(
						ok
							? { protocolVersion: PROTOCOL_VERSION, reqId: msg.reqId, ok: true, result: payload }
							: { protocolVersion: PROTOCOL_VERSION, reqId: msg.reqId, ok: false, error: payload }
					))
					if (msg.command === 'validateDestination') {
						reply(true, { valid: true, mode: 'explicitFolder', source: 'explicit', baseRoot: destDir, rootPath: destDir, realRoot: destDir, deviceId: '1' })
					} else if (msg.command === 'openTask') {
						if (openMode === 'stall') {
							openResolvers.push(() => reply(true, { committedRanges: [], partialSize: 0 }))
						} else if (openMode === 'fail') {
							reply(false, { code: 'IO_ERROR', message: 'Startup open failed' })
						} else {
							reply(true, { committedRanges: [], partialSize: 0 })
						}
					} else if (msg.command === 'abortTask' || msg.command === 'cleanupTask') {
						if (abortResolvers.length || openMode === 'stall') {
							abortResolvers.push(() => reply(true, { aborted: true, cleaned: true }))
						} else {
							reply(true, { aborted: true, cleaned: true })
						}
					} else if (msg.command === 'writeChunk') {
						reply(true, { bytesWritten: Buffer.from(msg.params.dataBase64, 'base64').length })
					} else if (msg.command === 'finalizeTask') {
						reply(false, { code: 'IO_ERROR', message: 'Save failed' })
					} else {
						reply(true, { committedRanges: [], partialSize: 0 })
					}
				},
			}
		})

		await webextEnv.setStorage({ simultaneousTasks: 1, hostDownloadLimits: [] })
		const payload = makeTestPayload(512)
		rangeServer.setRoute('/ok.bin', { data: payload, acceptRanges: false })

		// (a) Pause during stalled startup keeps slot until abort cleanup settles, then releases
		const tPause = await Task.create({
			...TaskData.default(),
			url: rangeServer.url('/ok.bin'),
			filenameTemplate: 'pause.bin',
			maxThreads: 1,
		} as MultithreadedTaskData)
		await waitUntil(() => openResolvers.length === 1)

		const waiterAfterPause = await Task.create({
			...TaskData.default(),
			url: rangeServer.url('/ok.bin'),
			filenameTemplate: 'waiter1.bin',
			maxThreads: 1,
		} as MultithreadedTaskData)
		assert.equal(waiterAfterPause.data.state, 'queued')

		tPause.pause()
		// openTask still in flight -> waiter still queued
		assert.equal(waiterAfterPause.data.state, 'queued')
		openResolvers.shift()!()
		await waitUntil(() => abortResolvers.length === 1)
		// abortTask still in flight -> waiter still queued
		assert.equal(waiterAfterPause.data.state, 'queued')
		openMode = 'ok'
		abortResolvers.shift()!()
		await waitUntil(() => waiterAfterPause.data.state === 'failed') // finalizeTask fails -> save failure releases slot!

		// (b) Reset during stalled startup releases slot once reset cleanup finishes
		openMode = 'stall'
		const tReset = await Task.create({
			...TaskData.default(),
			url: rangeServer.url('/ok.bin'),
			filenameTemplate: 'reset.bin',
			maxThreads: 1,
		} as MultithreadedTaskData)
		await waitUntil(() => openResolvers.length === 1)
		const waiterAfterReset = await Task.create({
			...TaskData.default(),
			url: rangeServer.url('/ok.bin'),
			filenameTemplate: 'waiter2.bin',
			maxThreads: 1,
		} as MultithreadedTaskData)
		assert.equal(waiterAfterReset.data.state, 'queued')
		tReset.reset()
		openResolvers.shift()!()
		await waitUntil(() => abortResolvers.length === 1)
		openMode = 'ok'
		abortResolvers.shift()!()
		await waitUntil(() => waiterAfterReset.data.state === 'failed')

		// (c) Startup failure releases slot to queued waiter
		openMode = 'fail'
		const tFailStart = await Task.create({
			...TaskData.default(),
			url: rangeServer.url('/ok.bin'),
			filenameTemplate: 'fail-start.bin',
			maxThreads: 1,
		} as MultithreadedTaskData)
		const waiterAfterFail = await Task.create({
			...TaskData.default(),
			url: rangeServer.url('/ok.bin'),
			filenameTemplate: 'waiter3.bin',
			maxThreads: 1,
		} as MultithreadedTaskData)
		await waitUntil(() => tFailStart.data.state === 'failed')
		await waitUntil(() => waiterAfterFail.data.state === 'failed')

		// (d) Active remove during Saving (SegmentedFile) cancels export and releases slot,
		// and a late callback from an earlier aborted attempt cannot release attempt 2's slot.
		webextEnv.setConnectNativeHandler(undefined)
		let dlId = 800
		webextEnv.setDownloadHandler(() => ++dlId)
		rangeServer.setRoute('/late-save.bin', { data: payload, acceptRanges: false })

		const tActiveRemove = await Task.create({
			...TaskData.default(),
			url: rangeServer.url('/late-save.bin'),
			filenameTemplate: 'active-remove.bin',
			storageAPI: 'SegmentedFile',
			maxThreads: 1,
		} as MultithreadedTaskData)
		await waitUntil(() => tActiveRemove.data.state === 'saving')
		const waiterAfterRemove = await Task.create({
			...TaskData.default(),
			url: rangeServer.url('/late-save.bin'),
			filenameTemplate: 'waiter4.bin',
			storageAPI: 'SegmentedFile',
			maxThreads: 1,
		} as MultithreadedTaskData)
		assert.equal(waiterAfterRemove.data.state, 'queued')

		tActiveRemove.remove()
		await waitUntil(() => waiterAfterRemove.data.state === 'saving')
		// Complete waiter4
		webextEnv.events.downloadsOnChanged.dispatch({ id: dlId, state: { current: 'complete' } })
		await waitUntil(() => waiterAfterRemove.data.state === 'completed')

		// Late callback test: start Attempt 1 with a hung fetch, pause it, start Attempt 2,
		// then settle Attempt 1's hung fetch -> Attempt 2 must KEEP its slot so competitor stays queued!
		let releaseAttempt1Fetch!: () => void
		let requestNum = 0
		multiServer.routes.set('/late-cb.bin', (_req, res) => {
			requestNum++
			if (requestNum === 1) {
				releaseAttempt1Fetch = () => {
					res.writeHead(200, { 'Content-Length': String(payload.length), 'Accept-Ranges': 'none' })
					res.end(payload)
				}
				return
			}
			// Attempt 2 waits in headers or body until we verify competitor stays queued
			res.writeHead(200, { 'Content-Length': String(payload.length * 2), 'Accept-Ranges': 'none' })
			res.write(payload)
			setTimeout(() => res.end(payload), 80)
		})

		const tLate = await Task.create({
			...TaskData.default(),
			url: multiServer.url('127.0.0.1', '/late-cb.bin'),
			filenameTemplate: 'late-cb.bin',
			storageAPI: 'SegmentedFile',
			maxThreads: 1,
		} as MultithreadedTaskData)
		await waitUntil(() => typeof releaseAttempt1Fetch === 'function')
		tLate.pause()
		await new Promise(r => setTimeout(r, 20))

		// Start Attempt 2 of tLate and queue a competitor behind it
		void tLate.start()
		await waitUntil(() => tLate.data.state === 'downloading')
		const competitor = await Task.create({
			...TaskData.default(),
			url: rangeServer.url('/ok.bin'),
			filenameTemplate: 'competitor.bin',
			storageAPI: 'SegmentedFile',
			maxThreads: 1,
		} as MultithreadedTaskData)
		assert.equal(competitor.data.state, 'queued')

		// Fire late callback from Attempt 1 -> Attempt 2 must NOT be interrupted or lose its slot!
		releaseAttempt1Fetch()
		await new Promise(r => setTimeout(r, 25))
		assert.equal(tLate.data.state, 'downloading')
		assert.equal(competitor.data.state, 'queued')

		// When Attempt 2 finishes saving, competitor runs and completes
		const dlCallsBeforeLate = recorded.downloadCalls.length
		await waitUntil(() => tLate.data.state === 'saving' && recorded.downloadCalls.length === dlCallsBeforeLate + 1)
		webextEnv.events.downloadsOnChanged.dispatch({ id: dlId, state: { current: 'complete' } })
		await waitUntil(() => competitor.data.state === 'saving' && recorded.downloadCalls.length === dlCallsBeforeLate + 2)
		webextEnv.events.downloadsOnChanged.dispatch({ id: dlId, state: { current: 'complete' } })
		await waitUntil(() => competitor.data.state === 'completed')
	})

	it('fails a rejected site handler and releases its startup reservation even before HTTP headers arrive', async t => {
		const handler = new Deferred<never>()
		const firstUrl = multiServer.url('127.0.0.1', '/pending-headers.bin')
		const invoke = SiteHandlerInvoker.prototype.invoke
		SiteHandlerInvoker.prototype.invoke = function (url) {
			return url === firstUrl ? handler.promise : invoke.call(this, url)
		}
		t.after(() => { SiteHandlerInvoker.prototype.invoke = invoke })
		multiServer.routes.set('/pending-headers.bin', () => { })
		rangeServer.setRoute('/after-handler-failure.bin', { data: makeTestPayload(512), acceptRanges: false })
		await webextEnv.setStorage({ simultaneousTasks: 1 })

		const data = { ...TaskData.default(), storageAPI: 'SegmentedFile', maxThreads: 1 } as const
		const first = await Task.create({ ...data, url: firstUrl })
		await waitUntil(() => multiServer.requests.some(request => request.url === '/pending-headers.bin'))
		const waiting = await Task.create({ ...data, url: rangeServer.url('/after-handler-failure.bin') })
		assert.equal(waiting.data.state, 'queued')

		handler.reject(new Error('Site metadata request failed'))
		await waitUntil(() => first.data.state === 'failed')
		assert.equal(first.data.error, 'Site metadata request failed')
		await waitUntil(() => waiting.data.state === 'completed')
	})

	it('holds the only slot for a removed browser export until its eventual download ID is canceled', async t => {
		const downloadId = new Deferred<number>()
		const cancellation = new Deferred<void>()
		const firstUrl = '/removed-export.bin'
		const nextUrl = '/after-removed-export.bin'
		for (const url of [firstUrl, nextUrl]) {
			rangeServer.setRoute(url, { data: makeTestPayload(512), acceptRanges: false })
		}
		await webextEnv.setStorage({ simultaneousTasks: 1 })
		webextEnv.setDownloadHandler(({ filename }) => filename === 'removed-export.bin' ? downloadId.promise : 902)
		const cancel = browser.downloads.cancel
		const cancelIds: number[] = []
		browser.downloads.cancel = (id: number) => {
			cancelIds.push(id)
			return cancellation.promise
		}
		t.after(() => { browser.downloads.cancel = cancel })

		const data = { ...TaskData.default(), storageAPI: 'SegmentedFile', maxThreads: 1 } as const
		const first = await Task.create({ ...data, url: rangeServer.url(firstUrl), filenameTemplate: 'removed-export.bin' })
		await waitUntil(() => recorded.downloadCalls.length === 1)
		const waiting = await Task.create({ ...data, url: rangeServer.url(nextUrl), filenameTemplate: 'waiting.bin' })
		assert.equal(waiting.data.state, 'queued')

		try {
			first.remove()
			await new Promise(resolve => setTimeout(resolve, 30))
			assert.equal(waiting.data.state, 'queued')
			assert.deepEqual(cancelIds, [])
			downloadId.resolve(901)
			await waitUntil(() => cancelIds.length === 1)
			assert.deepEqual(cancelIds, [901])
			await new Promise(resolve => setTimeout(resolve, 30))
			assert.equal(waiting.data.state, 'queued')
			assert.equal(rangeServer.requests.some(request => request.url === nextUrl), false)
		} finally {
			downloadId.resolve(901)
			cancellation.resolve()
		}
		await waitUntil(() => recorded.downloadCalls.length === 2)
		webextEnv.events.downloadsOnChanged.dispatch({ id: 902, state: { current: 'complete' } })
		await waitUntil(() => waiting.data.state === 'completed')
	})

	it('rechecks queued URL edits in-place and drains or drains-on-release on live settings updates while ignoring invalid updates (3.3, 3.4)', async () => {
		const payload = makeTestPayload(512)
		const deferredResponses = new Map<string, () => void>()
		const respond = (p: string) => {
			deferredResponses.get(p)!()
			deferredResponses.delete(p)
		}
		for (const p of ['/h1.bin', '/h2.bin', '/edit.bin', '/c1.bin', '/c2.bin', '/c3.bin', '/c4.bin']) {
			multiServer.routes.set(p, (_req, res) => {
				deferredResponses.set(p, () => {
					res.writeHead(200, { 'Content-Length': String(payload.length), 'Accept-Ranges': 'none' })
					res.end(payload)
				})
			})
		}

		await webextEnv.setStorage({
			simultaneousTasks: 4,
			hostDownloadLimits: [{ host: 'localhost', limit: 1 }],
		})

		// Fill localhost (1/1), then queue a second localhost task
		const tHostA = await Task.create({
			...TaskData.default(),
			url: multiServer.url('localhost', '/h1.bin'),
			filenameTemplate: 'h1.bin',
			storageAPI: 'SegmentedFile',
			maxThreads: 1,
		} as MultithreadedTaskData)
		await waitUntil(() => tHostA.data.state === 'downloading')

		const tQueuedEdit = await Task.create({
			...TaskData.default(),
			url: multiServer.url('localhost', '/h2.bin'),
			filenameTemplate: 'h2.bin',
			storageAPI: 'SegmentedFile',
			maxThreads: 1,
		} as MultithreadedTaskData)
		assert.equal(tQueuedEdit.data.state, 'queued')

		// Edit queued task URL to 127.0.0.1 (limit 4) -> rechecks capacity and starts immediately!
		tQueuedEdit.editData({ url: multiServer.url('127.0.0.1', '/edit.bin') })
		assert.equal(tQueuedEdit.data.submittedUrl, multiServer.url('127.0.0.1', '/edit.bin'))
		await waitUntil(() => tQueuedEdit.data.state === 'downloading')

		// Drain those two
		await waitUntil(() => deferredResponses.has('/h1.bin') && deferredResponses.has('/edit.bin'))
		respond('/h1.bin')
		respond('/edit.bin')
		await waitUntil(() => tHostA.data.state === 'completed' && tQueuedEdit.data.state === 'completed')

		// Live settings updates: invalid update rejected, raising/removing starts queued, lowering drains existing work
		await webextEnv.setStorage({
			simultaneousTasks: 3,
			hostDownloadLimits: [{ host: 'localhost', limit: 1 }],
		})

		const c1 = await Task.create({
			...TaskData.default(),
			url: multiServer.url('localhost', '/c1.bin'),
			filenameTemplate: 'c1.bin',
			storageAPI: 'SegmentedFile',
			maxThreads: 1,
		} as MultithreadedTaskData)
		const c2 = await Task.create({
			...TaskData.default(),
			url: multiServer.url('localhost', '/c2.bin'),
			filenameTemplate: 'c2.bin',
			storageAPI: 'SegmentedFile',
			maxThreads: 1,
		} as MultithreadedTaskData)
		const c3 = await Task.create({
			...TaskData.default(),
			url: multiServer.url('localhost', '/c3.bin'),
			filenameTemplate: 'c3.bin',
			storageAPI: 'SegmentedFile',
			maxThreads: 1,
		} as MultithreadedTaskData)
		await waitUntil(() => c1.data.state === 'downloading')
		assert.equal(c2.data.state, 'queued')
		assert.equal(c3.data.state, 'queued')

		// Invalid settings updates must keep localhost=1 and global=3 in effect
		await webextEnv.setStorage({ simultaneousTasks: 0 })
		await webextEnv.setStorage({ hostDownloadLimits: [{ host: 'localhost', limit: 2 }, { host: 'LOCALHOST.', limit: 3 }] })
		await new Promise(r => setTimeout(r, 20))
		assert.equal(c2.data.state, 'queued')
		assert.equal(c3.data.state, 'queued')

		// Raise localhost limit to 2 -> c2 starts immediately while c3 stays queued
		await webextEnv.setStorage({ hostDownloadLimits: [{ host: 'localhost', limit: 2 }] })
		await waitUntil(() => c2.data.state === 'downloading')
		assert.equal(c3.data.state, 'queued')

		// Remove localhost override (inherits global 3) -> c3 starts immediately (3/3 active on localhost)
		await webextEnv.setStorage({ hostDownloadLimits: [] })
		await waitUntil(() => c3.data.state === 'downloading')

		// Lower localhost override to 1 while 3 are active -> all 3 continue, c4 queues until active < 1
		await webextEnv.setStorage({
			simultaneousTasks: 5,
			hostDownloadLimits: [{ host: 'localhost', limit: 1 }],
		})
		const c4 = await Task.create({
			...TaskData.default(),
			url: multiServer.url('localhost', '/c4.bin'),
			filenameTemplate: 'c4.bin',
			storageAPI: 'SegmentedFile',
			maxThreads: 1,
		} as MultithreadedTaskData)
		assert.equal(c4.data.state, 'queued')
		assert.equal(c1.data.state, 'downloading')
		assert.equal(c2.data.state, 'downloading')
		assert.equal(c3.data.state, 'downloading')

		// Complete c1 (active drops 3 -> 2): still >= 1, c4 stays queued
		await waitUntil(() => deferredResponses.has('/c1.bin') && deferredResponses.has('/c2.bin') && deferredResponses.has('/c3.bin'))
		respond('/c1.bin')
		await waitUntil(() => c1.data.state === 'completed')
		assert.equal(c4.data.state, 'queued')

		// Complete c2 (active drops 2 -> 1): still >= 1, c4 stays queued
		respond('/c2.bin')
		await waitUntil(() => c2.data.state === 'completed')
		assert.equal(c4.data.state, 'queued')

		// Complete c3 (active drops 1 -> 0 < 1): c4 starts!
		respond('/c3.bin')
		await waitUntil(() => c3.data.state === 'completed')
		await waitUntil(() => c4.data.state === 'downloading')
		await waitUntil(() => deferredResponses.has('/c4.bin'))
		respond('/c4.bin')
		await waitUntil(() => c4.data.state === 'completed')
	})
})
