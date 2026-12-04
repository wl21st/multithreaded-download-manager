import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { webextEnv, recorded } from '../helpers/webext-env.js'
import { RangeServer, makeTestPayload } from '../helpers/range-server.js'
import { SimpleStorage } from '../../src/util/storage.js'
import { TaskData, MultithreadedTaskData } from '../../src/common/task-data.js'
import { handleWebpageMenuAction } from '../../src/background/webpage-menu.js'
import { nativeHostClient } from '../../src/background/native-host-client.js'

webextEnv.enableWebRequestFetchBridge(true)

async function waitUntil(predicate: () => boolean, timeoutMs = 4000) {
	const start = Date.now()
	while (!predicate()) {
		if (Date.now() - start > timeoutMs) {
			throw new Error('Timed out waiting for condition')
		}
		await new Promise(r => setTimeout(r, 10))
	}
}

describe('webpage menu paused creation & scheduler integration', () => {
	const server = new RangeServer()
	const tempDirs: string[] = []
	const spiedConnectionUrls: string[] = []
	let Task!: typeof import('../../src/background/task.js').Task
	let MultithreadedTask!: typeof import('../../src/background/multithreaded-task.js').MultithreadedTask
	let StreamsConnection!: typeof import('../../src/background/connection.js').StreamsConnection
	let origGetPreferredConnectionClass!: typeof MultithreadedTask.getPreferredConnectionClass

	function mkTmp(prefix = 'mdm-wpmenu-') {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
		tempDirs.push(dir)
		return dir
	}

	before(async () => {
		await server.start()
		webextEnv.enableRealNativeHostBridge(true)
		await webextEnv.setStorage({
			simultaneousTasks: 1,
			removeCompletedTasksOnStart: false,
			removeFailedTasksOnStart: false,
			newTaskAtTop: true,
			destinationMode: 'explicitFolder',
			destinationPath: mkTmp(),
			destinationSubfolder: '',
		})

		const taskMod = await import('../../src/background/task.js')
		Task = taskMod.Task
		const mtMod = await import('../../src/background/multithreaded-task.js')
		MultithreadedTask = mtMod.MultithreadedTask
		const connMod = await import('../../src/background/connection.js')
		StreamsConnection = connMod.StreamsConnection

		await MultithreadedTask.initialization

		origGetPreferredConnectionClass = MultithreadedTask.getPreferredConnectionClass
		class SpyStreamsConnection extends StreamsConnection {
			constructor(
				request: Request,
				onFinish: () => void,
				options?: { expectedSize?: number; requestSubstituteFilename?: boolean }
			) {
				spiedConnectionUrls.push(request.url)
				super(request, onFinish, options)
			}
		}
		MultithreadedTask.getPreferredConnectionClass = () => SpyStreamsConnection
	})

	after(async () => {
		MultithreadedTask.getPreferredConnectionClass = origGetPreferredConnectionClass
		for (const t of [...(Task as any).list]) {
			t.remove()
		}
		nativeHostClient.disconnect()
		webextEnv.enableRealNativeHostBridge(false)
		await webextEnv.closeRealNativeHosts()
		await server.close()
		webextEnv.enableWebRequestFetchBridge(false)
		while (tempDirs.length) {
			fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
		}
	})

	afterEach(async () => {
		for (const t of [...(Task as any).list]) {
			t.remove()
		}
		await new Promise(r => setTimeout(r, 20))
		spiedConnectionUrls.length = 0
		server.clearRoutes()
		webextEnv.setDownloadHandler(undefined)
		webextEnv.resetRecorded()
		await webextEnv.setStorage({
			simultaneousTasks: 1,
			destinationMode: 'explicitFolder',
			destinationPath: mkTmp(),
			destinationSubfolder: '',
		})
	})

	it('queues Download now under simultaneousTasks limit and starts when capacity frees up (2.2)', async () => {
		const slowPayload = makeTestPayload(4096)
		const queuedPayload = makeTestPayload(2048)
		server.setRoute('/occupy.bin', {
			data: slowPayload,
			acceptRanges: false,
			chunkSize: 1024,
			chunkDelayMs: 40,
		})
		server.setRoute('/queued-from-menu.bin', {
			data: queuedPayload,
			acceptRanges: false,
		})

		const firstTask = await Task.create({
			...TaskData.default(),
			url: server.url('/occupy.bin'),
			filenameTemplate: 'occupy.bin',
			maxThreads: 1,
			minChunkSize: 1,
			maxRetries: 0,
		} as MultithreadedTaskData)

		await waitUntil(() => firstTask.data.state === 'downloading')

		const result = await handleWebpageMenuAction(
			'download',
			{ linkUrl: server.url('/queued-from-menu.bin') },
			{ id: 1, url: 'https://page.example/downloads' },
			{
				openPanelIn: async () => { },
				openPopupWindow: async () => { },
				createTask: data => Task.createAdmittedBatch([data]).then(results => results[0]),
				getURL: p => `moz-extension://test-id${p}`,
			}
		)
		if (result.outcome !== 'task-created') assert.fail(`Unexpected outcome: ${result.outcome}`)
		const queuedTask = Task.get((result.task as any).taskId)!
		assert.equal(queuedTask.data.state, 'queued')
		assert.equal(queuedTask.data.referrer, 'https://page.example/downloads')
		// Queued task issued no connection while slot was occupied
		assert.equal(
			spiedConnectionUrls.filter(u => u.includes('/queued-from-menu.bin')).length,
			0
		)
		const duplicate = await handleWebpageMenuAction(
			'download',
			{ linkUrl: server.url('/queued-from-menu.bin') },
			{ id: 1, url: 'https://page.example/downloads' },
			{
				openPanelIn: async () => { },
				openPopupWindow: async () => { },
				createTask: data => Task.createAdmittedBatch([data]).then(results => results[0]),
				getURL: p => `moz-extension://test-id${p}`,
			}
		)
		assert.equal(duplicate.outcome, 'task-duplicate')
		assert.equal(recorded.notificationsCreateCalls.length, 1)

		// Once first task completes, queued task starts and completes via scheduler
		await waitUntil(() => firstTask.data.state === 'completed')
		await waitUntil(() => queuedTask.data.state === 'completed')
		assert.ok(spiedConnectionUrls.some(u => u.includes('/queued-from-menu.bin')))
		assert.ok(server.requests.some(r => r.url === '/queued-from-menu.bin'))
	})

	it('issues zero requests for Add paused across idle capacity and persisted reload until explicit Start (2.5)', async () => {
		const pausedPayload = makeTestPayload(2048)
		const otherPayload = makeTestPayload(1024)
		const pausedUrl = server.url('/collected-paused.bin')
		server.setRoute('/collected-paused.bin', {
			data: pausedPayload,
			acceptRanges: false,
		})
		server.setRoute('/other-active.bin', {
			data: otherPayload,
			acceptRanges: false,
			chunkSize: 512,
			chunkDelayMs: 25,
		})

		// 1) Create paused task via submenu handler
		const outcome = await handleWebpageMenuAction(
			'paused',
			{ linkUrl: pausedUrl },
			{ id: 9, url: 'https://source.example/index.html' },
			{
				openPanelIn: async () => { },
				openPopupWindow: async () => { },
				createTask: data => Task.createAdmittedBatch([data]).then(results => results[0]),
				getURL: p => `moz-extension://test-id${p}`,
			}
		)
		if (outcome.outcome !== 'task-created') assert.fail(`Unexpected outcome: ${outcome.outcome}`)
		const pausedTask = Task.get((outcome.task as any).taskId)!
		const taskId = pausedTask.id
		assert.equal(pausedTask.data.state, 'paused')
		assert.equal(pausedTask.data.url, pausedUrl)
		assert.equal(pausedTask.data.referrer, 'https://source.example/index.html')
		assert.deepEqual(spiedConnectionUrls, [])
		assert.equal(server.requests.length, 0)
		const duplicatePaused = await handleWebpageMenuAction(
			'paused',
			{ linkUrl: pausedUrl },
			{ id: 9, url: 'https://source.example/index.html' },
			{
				openPanelIn: async () => { },
				openPopupWindow: async () => { },
				createTask: data => Task.createAdmittedBatch([data]).then(results => results[0]),
				getURL: p => `moz-extension://test-id${p}`,
			}
		)
		assert.equal(duplicatePaused.outcome, 'task-duplicate')
		assert.equal(recorded.notificationsCreateCalls.length, 1)

		// 2) Run another task to completion so scheduler frees capacity and runs its queue timer
		const otherTask = await Task.create({
			...TaskData.default(),
			url: server.url('/other-active.bin'),
			filenameTemplate: 'other-active.bin',
			maxThreads: 1,
			minChunkSize: 1,
			maxRetries: 0,
		} as MultithreadedTaskData)
		await waitUntil(() => otherTask.data.state === 'completed')
		await new Promise(r => setTimeout(r, 30))

		assert.equal(pausedTask.data.state, 'paused')
		assert.equal(spiedConnectionUrls.filter(u => u === pausedUrl).length, 0)
		assert.equal(server.requests.filter(r => r.url === '/collected-paused.bin').length, 0)

		// 3) Simulate persisted-state reload from SimpleStorage('tasks')
		const tasksDb = await SimpleStorage.create('tasks')
		const persistedRecord = await tasksDb.get(taskId) as TaskData
		tasksDb.close()
		assert.ok(persistedRecord)
		assert.equal(persistedRecord.state, 'paused')
		assert.equal(persistedRecord.url, pausedUrl)

		// Remove in-memory task instances without deleting persisted record, then reload
		const listRef = (Task as any).list as InstanceType<typeof Task>[]
		listRef.splice(0, listRef.length)
		const reloadedTask = await Task.create(persistedRecord, taskId)
		await new Promise(r => setTimeout(r, 30))

		assert.equal(reloadedTask.data.state, 'paused')
		assert.equal(spiedConnectionUrls.filter(u => u === pausedUrl).length, 0)
		assert.equal(server.requests.filter(r => r.url === '/collected-paused.bin').length, 0)

		// 4) Explicit Start respects simultaneousTasks queueing when full, then completes when free
		server.setRoute('/blocker.bin', {
			data: otherPayload,
			acceptRanges: false,
			chunkSize: 256,
			chunkDelayMs: 40,
		})
		const blocker = await Task.create({
			...TaskData.default(),
			url: server.url('/blocker.bin'),
			filenameTemplate: 'blocker.bin',
			maxThreads: 1,
			minChunkSize: 1,
			maxRetries: 0,
		} as MultithreadedTaskData)
		await waitUntil(() => blocker.data.state === 'downloading')

		reloadedTask.start()
		assert.equal(reloadedTask.data.state, 'queued')
		assert.equal(spiedConnectionUrls.filter(u => u === pausedUrl).length, 0)
		assert.equal(server.requests.filter(r => r.url === '/collected-paused.bin').length, 0)

		await waitUntil(() => blocker.data.state === 'completed')
		await waitUntil(() => reloadedTask.data.state === 'completed')
		assert.equal(spiedConnectionUrls.filter(u => u === pausedUrl).length, 1)
		assert.equal(server.requests.filter(r => r.url === '/collected-paused.bin').length, 1)
	})
})
