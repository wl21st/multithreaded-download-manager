import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import * as http from 'node:http'
import { webextEnv } from '../helpers/webext-env.js'
import { makeTestPayload } from '../helpers/range-server.js'
import { SimpleStorage } from '../../src/util/storage.js'
import { Deferred } from '../../src/util/promise.js'
import { TaskData, MultithreadedTaskData } from '../../src/common/task-data.js'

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

describe('Queue startup restoration, redirect identity preservation, and fallback order (3.3)', () => {
	const startedOrder: string[] = []
	const deferredRepliesByUrl = new Map<string, () => void>()
	let server!: http.Server
	let port = 0
	let Task!: typeof import('../../src/background/task.js').Task
	let MultithreadedTask!: typeof import('../../src/background/multithreaded-task.js').MultithreadedTask

	before(async () => {
		const payload = makeTestPayload(512)
		server = http.createServer((req, res) => {
			startedOrder.push(`${req.headers.host}${req.url}`)
			if (req.url === '/redirect-final') {
				res.writeHead(200, { 'Content-Length': String(payload.length), 'Accept-Ranges': 'none' })
				res.end(payload)
				return
			}
			deferredRepliesByUrl.set(req.url || '/', () => {
				res.writeHead(200, { 'Content-Length': String(payload.length), 'Accept-Ranges': 'none' })
				res.end(payload)
			})
		})
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
		port = (server.address() as { port: number }).port

		// Seed settings: global cap 2, localhost limit 1 (using case + trailing dot to test startup normalization)
		await webextEnv.setStorage({
			simultaneousTasks: 2,
			hostDownloadLimits: [{ host: 'LOCALHOST.', limit: 1 }],
			removeCompletedTasksOnStart: false,
			removeFailedTasksOnStart: false,
		})

		// Seed persisted tasks BEFORE importing background/task:
		// 1) Task 10: redirected task originally submitted to localhost, currently pointing at 127.0.0.1, with queueOrder 2
		// 2) Task 20: deliberately paused task (must stay paused)
		// 3) Task 30: queued task on localhost with queueOrder 1 (older queueOrder than Task 10 despite higher ID!)
		// 4) Task 40: older queued record WITHOUT queueOrder on 127.0.0.1 (fallback ID order)
		// 5) Task 50: older interrupted downloading record WITHOUT queueOrder on 127.0.0.1 (fallback ID order)
		const tasksDB = await SimpleStorage.create('tasks')
		await tasksDB.set(10, {
			type: 'MultithreadedTask',
			url: `http://127.0.0.1:${port}/redirect-final`,
			submittedUrl: `http://localhost:${port}/redirect-origin`,
			filenameTemplate: 't10.bin',
			state: 'queued',
			queueOrder: 2,
			creationDate: new Date(),
			inum: 1,
			maxThreads: 1,
			minChunkSize: 1024,
			maxRetries: 0,
			storageAPI: 'SegmentedFile',
		} as MultithreadedTaskData)
		await tasksDB.set(15, {
			...TaskData.default(),
			url: `http://127.0.0.1:${port}/paused-during-restore`,
			filenameTemplate: 't15.bin',
			state: 'queued',
			queueOrder: 3,
			storageAPI: 'SegmentedFile',
		} as MultithreadedTaskData)
		await tasksDB.set(20, {
			type: 'MultithreadedTask',
			url: `http://127.0.0.1:${port}/deliberate-pause`,
			filenameTemplate: 't20.bin',
			state: 'paused',
			creationDate: new Date(),
			inum: 2,
			maxThreads: 1,
			minChunkSize: 1024,
			maxRetries: 0,
			storageAPI: 'SegmentedFile',
		} as MultithreadedTaskData)
		await tasksDB.set(30, {
			type: 'MultithreadedTask',
			url: `http://localhost:${port}/queued-first`,
			filenameTemplate: 't30.bin',
			state: 'queued',
			queueOrder: 1,
			creationDate: new Date(),
			inum: 3,
			maxThreads: 1,
			minChunkSize: 1024,
			maxRetries: 0,
			storageAPI: 'SegmentedFile',
		} as MultithreadedTaskData)
		await tasksDB.set(40, {
			type: 'MultithreadedTask',
			url: `http://127.0.0.1:${port}/legacy-q40`,
			filenameTemplate: 't40.bin',
			state: 'queued',
			creationDate: new Date(),
			inum: 4,
			maxThreads: 1,
			minChunkSize: 1024,
			maxRetries: 0,
			storageAPI: 'SegmentedFile',
		} as MultithreadedTaskData)
		await tasksDB.set(50, {
			type: 'MultithreadedTask',
			url: `http://127.0.0.1:${port}/legacy-dl50`,
			filenameTemplate: 't50.bin',
			state: 'downloading',
			creationDate: new Date(),
			inum: 5,
			maxThreads: 1,
			minChunkSize: 1024,
			maxRetries: 0,
			storageAPI: 'SegmentedFile',
		} as MultithreadedTaskData)
		tasksDB.close()

		const restoreGate = new Deferred<void>()
		let midRestore = false
		const get = SimpleStorage.prototype.get
		SimpleStorage.prototype.get = async function <T>(key: IDBValidKey) {
			if (key === 20) {
				midRestore = true
				await restoreGate.promise
			}
			return get.call<SimpleStorage, [IDBValidKey], Promise<T>>(this, key)
		}
		try {
			Task = (await import('../../src/background/task.js')).Task
			MultithreadedTask = (await import('../../src/background/multithreaded-task.js')).MultithreadedTask
			await waitUntil(() => midRestore)
			const task = Task.get(15)!
			assert.equal(task.data.state, 'queued')
			task.pause()
			assert.equal(task.data.state, 'paused')
		} finally {
			SimpleStorage.prototype.get = get
			restoreGate.resolve()
		}
		await MultithreadedTask.initialization
	})

	after(async () => {
		for (const t of [...(Task as any).list]) {
			t.remove()
		}
		await new Promise(r => setTimeout(r, 20))
		await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()))
		webextEnv.enableWebRequestFetchBridge(false)
	})

	it('restores saved queueOrder first, skips saturated submitted host across redirect, applies ID fallback for legacy records, and keeps deliberate pauses paused', async () => {
		const t10 = Task.get(10)!
		const t15 = Task.get(15)!
		const t20 = Task.get(20)!
		const t30 = Task.get(30)!
		const t40 = Task.get(40)!
		const t50 = Task.get(50)!

		//Wait for initial admission batch (global cap = 2):
		// 1st admitted: t30 (queueOrder 1, localhost 1/1)
		// Skipped: t10 (queueOrder 2, submittedUrl is localhost -> localhost is full 1/1 despite redirected url=127.0.0.1!)
		// 2nd admitted: t40 (no queueOrder, smallest task ID 40, host 127.0.0.1)
		// Remaining queued: t10, t50. t20 stays paused!
		await waitUntil(() => startedOrder.length === 2)
		assert.equal(t30.data.state, 'downloading')
		assert.equal(t40.data.state, 'downloading')
		assert.equal(t10.data.state, 'queued')
		assert.equal(t50.data.state, 'queued')
		assert.equal(t20.data.state, 'paused')
		assert.equal(t10.data.submittedUrl, `http://localhost:${port}/redirect-origin`)
		// Note: HTTP arrival between localhost and 127.0.0.1 can race due to OS DNS lookup,
		// so assert the exact admitted URL set here and verify dispatch order via scheduler logs/completion.
		assert.deepEqual(new Set(startedOrder), new Set([
			`localhost:${port}/queued-first`,
			`127.0.0.1:${port}/legacy-q40`,
		]))
		// Verify t30 (queueOrder 1) was dispatched before t40 (no queueOrder, ID 40) by checking t30.data.queueOrder < t40.data.queueOrder
		assert.ok((t30.data.queueOrder ?? 0) < (t40.data.queueOrder ?? 0))
		assert.ok((t40.data.queueOrder ?? 0) < (t50.data.queueOrder ?? 0))

		// Finish t30 (localhost) -> localhost opens up, so t10 (queueOrder 2, older than t50) starts next!
		deferredRepliesByUrl.get('/queued-first')!()
		await waitUntil(() => t30.data.state === 'completed')
		await waitUntil(() => t10.data.state === 'completed')
		assert.equal(startedOrder[2], `127.0.0.1:${port}/redirect-final`)

		// Finish t40 -> t50 starts and completes; t20 remains paused throughout!
		deferredRepliesByUrl.get('/legacy-q40')!()
		await waitUntil(() => t40.data.state === 'completed')
		await waitUntil(() => deferredRepliesByUrl.has('/legacy-dl50'))
		deferredRepliesByUrl.get('/legacy-dl50')!()
		await waitUntil(() => t50.data.state === 'completed')
		assert.equal(t20.data.state, 'paused')
		assert.equal(t15.data.state, 'paused')
		assert.equal(startedOrder.some(url => url.endsWith('/paused-during-restore')), false)
	})
})
