import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv } from '../helpers/webext-env.js'
import { RangeServer, makeTestPayload } from '../helpers/range-server.js'
import { TaskData, MultithreadedTaskData } from '../../src/common/task-data.js'

webextEnv.enableWebRequestFetchBridge(true)

async function waitUntil(predicate: () => boolean, timeoutMs = 6000) {
	const start = Date.now()
	while (!predicate()) {
		if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for condition')
		await new Promise(r => setTimeout(r, 10))
	}
}

describe('MultithreadedTask network handling', () => {
	const server = new RangeServer()
	let Task!: typeof import('../../src/background/task.js').Task

	const baseData = (url: string, extra: Partial<MultithreadedTaskData> = {}) => ({
		...TaskData.default(),
		url,
		filenameTemplate: 'out.bin',
		storageAPI: 'SegmentedFile',
		maxThreads: 1,
		minChunkSize: 1,
		maxRetries: 0,
		...extra,
	} as MultithreadedTaskData)

	before(async () => {
		await server.start()
		await webextEnv.setStorage({
			removeCompletedTasksOnStart: false,
			removeFailedTasksOnStart: false,
			connectionTimeout: 0.3,
			transferTimeout: 0.3,
		})
		Task = (await import('../../src/background/task.js')).Task
		await (await import('../../src/background/multithreaded-task.js')).MultithreadedTask.initialization
	})

	after(async () => {
		for (const t of [...(Task as any).list]) t.remove()
		await server.close()
		webextEnv.enableWebRequestFetchBridge(false)
	})

	afterEach(() => {
		server.clearRoutes()
		server.requests.length = 0
		webextEnv.setDownloadHandler(undefined)
		webextEnv.resetRecorded()
	})

	it('moves URL credentials into a Basic Authorization header and strips them from the request URL', async () => {
		server.setRoute('/auth.bin', { data: makeTestPayload(1024) })
		const url = new URL(server.url('/auth.bin'))
		url.username = 'user'
		url.password = 'secret'
		const task = await Task.create(baseData(url.href))
		await waitUntil(() => task.data.state !== 'downloading' && task.data.state !== 'queued' && server.requests.length > 0)
		const auth = server.requests[0].headers.authorization
		assert.equal(auth, 'Basic ' + Buffer.from('user:secret', 'utf8').toString('base64'))
		assert.equal(server.requests[0].url, '/auth.bin')
		task.remove()
	})

	it('does not add Authorization when the URL has no credentials', async () => {
		server.setRoute('/plain.bin', { data: makeTestPayload(1024) })
		const task = await Task.create(baseData(server.url('/plain.bin')))
		await waitUntil(() => server.requests.length > 0)
		assert.equal(server.requests[0].headers.authorization, undefined)
		task.remove()
	})

	it('fails a connection that never responds once connectionTimeout elapses', async () => {
		server.setRoute('/hang.bin', {
			data: makeTestPayload(1024),
			onRequest: (_req, res) => new Promise<boolean>(resolve => {
				res.on('close', () => resolve(true))
			}),
		})
		const task = await Task.create(baseData(server.url('/hang.bin')))
		await waitUntil(() => task.data.state === 'failed')
		assert.ok(task.data.error)
		task.remove()
	})

	it('fails a transfer that stalls after the first bytes once transferTimeout elapses', async () => {
		server.setRoute('/stall.bin', {
			data: makeTestPayload(2048),
			acceptRanges: false,
			chunkSize: 512,
			chunkDelayMs: 3000,
		})
		const task = await Task.create(baseData(server.url('/stall.bin')))
		await waitUntil(() => task.data.state === 'failed')
		assert.ok(task.data.error)
		task.remove()
	})
})
