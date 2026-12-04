import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv, recorded } from '../helpers/webext-env.js'
import { RangeServer, makeTestPayload } from '../helpers/range-server.js'
import { TaskData, MultithreadedTaskData } from '../../src/common/task-data.js'

webextEnv.enableWebRequestFetchBridge(true)
async function waitUntil(predicate: () => boolean) {
	const deadline = Date.now() + 5000
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error('Timed out')
		await new Promise(r => setTimeout(r, 10))
	}
}

describe('retained-content finalization', () => {
	const server = new RangeServer()
	let Task!: typeof import('../../src/background/task.js').Task
	let MultithreadedTask!: typeof import('../../src/background/multithreaded-task.js').MultithreadedTask
	before(async () => {
		await server.start()
		await webextEnv.setStorage({ keepCompletedTasksContent: false })
		Task = (await import('../../src/background/task.js')).Task
		MultithreadedTask = (await import('../../src/background/multithreaded-task.js')).MultithreadedTask
		await MultithreadedTask.initialization
	})
	afterEach(() => {
		for (const task of [...(Task as any).list]) task.remove()
		webextEnv.setDownloadHandler(undefined)
		webextEnv.resetRecorded()
		server.clearRoutes()
	})
	after(async () => { await server.close(); webextEnv.enableWebRequestFetchBridge(false) })
	async function create(overrides: Partial<MultithreadedTaskData> = {}) {
		return await Task.create({ ...TaskData.default(), url: server.url('/file'),
			filenameTemplate: '中文.zip', storageAPI: 'SegmentedFile', maxThreads: 1, minChunkSize: 1, maxRetries: 0,
			...overrides } as MultithreadedTaskData) as InstanceType<typeof MultithreadedTask>
	}
	it('retains non-resumable and unknown-length bytes and retries an edited name without a request', async () => {
		for (const omitContentLength of [false, true]) {
			const payload = makeTestPayload(4096)
			server.setRoute('/file', { data: payload, acceptRanges: false, omitContentLength })
			webextEnv.setDownloadHandler(() => { throw new Error('Permission denied') })
			const task = await create()
			await waitUntil(() => task.data.state === 'failed')
			assert.equal(task.data.finalizationReady, true)
			assert.equal(task.data.totalSize, payload.length)
			const requests = server.requests.length
			const originalURL = task.data.url
			task.editData({ filenameTemplate: '日本語_한글.zip', url: server.url('/different'), checksum: 'bad' })
			assert.equal(task.data.url, originalURL)
			assert.equal(task.data.checksum, undefined)
			assert.equal(task.data.filename, '日本語_한글.zip')
			let saved: Uint8Array | undefined
			webextEnv.setDownloadHandler(async opts => {
				saved = new Uint8Array(await (await fetch(opts.url)).arrayBuffer())
				setTimeout(() => webextEnv.events.downloadsOnChanged.dispatch({ id: 401, state: { current: 'complete' } }), 0)
				return 401
			})
			const calls = recorded.downloadCalls.length
			await Promise.all([task.start(), task.start(), task.saveFile()])
			assert.equal(task.data.state, 'completed')
			assert.deepEqual(saved, payload)
			assert.equal(recorded.downloadCalls.length, calls + 1)
			assert.equal(server.requests.length, requests)
			task.remove()
		}
	})
	it('reloads a failed save from persisted bytes and finalizes without fetching', async () => {
		const payload = makeTestPayload(1024)
		server.setRoute('/file', { data: payload, acceptRanges: false })
		webextEnv.setDownloadHandler(() => { throw new Error('Disk full') })
		const task = await create()
		await waitUntil(() => task.data.state === 'failed')
		const requests = server.requests.length
		const reloaded = await Task.create({ ...task.data }, task.id) as InstanceType<typeof MultithreadedTask>
		reloaded.editData({ filenameTemplate: 'reloaded.zip' })
		let saved: Uint8Array | undefined
		webextEnv.setDownloadHandler(async opts => {
			saved = new Uint8Array(await (await fetch(opts.url)).arrayBuffer())
			setTimeout(() => webextEnv.events.downloadsOnChanged.dispatch({ id: 402, state: { current: 'complete' } }), 0)
			return 402
		})
		await reloaded.finishLegacyExport()
		assert.equal(reloaded.data.state, 'completed')
		assert.deepEqual(saved, payload)
		assert.equal(server.requests.length, requests)
	})
	it('clears retained readiness on Reset and invalidates an in-flight export on Remove', async () => {
		server.setRoute('/file', { data: makeTestPayload(512) })
		webextEnv.setDownloadHandler(() => { throw new Error('Disk full') })
		const task = await create()
		await waitUntil(() => task.data.state === 'failed')
		task.reset()
		assert.equal(task.data.finalizationReady, false)
		assert.equal(task.data.totalSize, undefined)
		webextEnv.setDownloadHandler(() => 403)
		task.start()
		await waitUntil(() => recorded.downloadCalls.length === 2)
		await new Promise(r => setTimeout(r, 10))
		task.remove()
		webextEnv.events.downloadsOnChanged.dispatch({ id: 403, state: { current: 'complete' } })
		await new Promise(r => setTimeout(r, 20))
		assert.equal(Task.get(task.id), undefined)
		assert.notEqual(task.data.state, 'completed')
		assert.ok(recorded.cancelCalls.includes(403))
	})
	it('uses a Unicode candidate first and one ASCII header fallback on explicit filename rejection', async () => {
		server.setRoute('/file', { data: makeTestPayload(512) })
		let attempts = 0
		webextEnv.setDownloadHandler(() => {
			if (++attempts === 1) throw new Error('filename must not contain illegal characters')
			setTimeout(() => webextEnv.events.downloadsOnChanged.dispatch({ id: 404, state: { current: 'complete' } }), 0)
			return 404
		})
		const task = await create({ filenameTemplate: 'trusted/*name*', substituteFilename: '中文.zip',
			filenameMetadata: { name: '中文.zip', source: 'filename*', encoding: 'utf-8', decoded: true, fallbackName: 'backup.zip' } })
		await waitUntil(() => task.data.state === 'completed')
		assert.deepEqual(recorded.downloadCalls.map(c => c.filename), ['trusted/中文.zip', 'trusted/backup.zip'])
		assert.equal(new Set(recorded.downloadCalls.map(c => c.url)).size, 1)
		assert.equal(new Set(recorded.downloadCalls.map(c => c.saveAs)).size, 1)
		assert.ok(recorded.downloadCalls.every(c => (c as any).conflictAction === 'uniquify'))
		assert.equal(task.data.originalFilename, 'trusted/中文.zip')
		assert.equal(server.requests.length, 1)
	})
	it('bounds exhausted filename fallback and emits escaped diagnostics without raw backend details', async () => {
		server.setRoute('/file', { data: makeTestPayload(512) })
		webextEnv.setDownloadHandler(() => { throw new Error('filename must not contain illegal characters https://user:secret@example.com/private') })
		const task = await create({ filenameTemplate: '中文\u202E.zip' })
		await waitUntil(() => task.data.state === 'failed')
		assert.ok(recorded.downloadCalls.length >= 2 && recorded.downloadCalls.length <= 3)
		assert.equal(task.data.finalizationReady, true)
		assert.equal(recorded.downloadCalls[1].filename, `download-${task.id}.zip`)
		const diagnostics = task.logger.get(0).filter(item => item.level !== 'info')
		const text = JSON.stringify(diagnostics)
		assert.ok(text.includes('U+202E'))
		assert.ok(text.includes('firefox-downloads'))
		assert.ok(text.includes('final-export'))
		assert.ok(!text.includes('secret') && !text.includes('https://'))
		assert.ok(!text.includes('\u202E'))
		assert.ok(task.data.error?.includes('filename'))
	})
	it('does not retry filenames after cancellation, disk, permission, drive or unknown errors', async () => {
		server.setRoute('/file', { data: makeTestPayload(256) })
		for (const error of ['Download canceled', 'FILE_NO_SPACE', 'FILE_ACCESS_DENIED', 'Drive unavailable', 'Unknown failure']) {
			webextEnv.resetRecorded()
			webextEnv.setDownloadHandler(() => { throw new Error(error) })
			const task = await create()
			await waitUntil(() => task.data.state === 'failed')
			assert.equal(recorded.downloadCalls.length, 1, error)
			assert.equal(task.data.finalizationReady, true)
			task.remove()
		}
	})
	it('classifies FILE_NAME_TOO_LONG from browser settlement and stops on a subsequent operational failure', async () => {
		server.setRoute('/file', { data: makeTestPayload(256) })
		let attempts = 0
		webextEnv.setDownloadHandler(() => {
			if (++attempts > 1) throw new Error('Permission denied')
			setTimeout(() => webextEnv.events.downloadsOnChanged.dispatch({ id: 405, error: { current: 'FILE_NAME_TOO_LONG' } }), 0)
			return 405
		})
		const task = await create()
		await waitUntil(() => task.data.state === 'failed')
		assert.equal(attempts, 2)
		assert.equal(task.data.finalizationReady, true)
	})

	it('does not try a second ASCII fallback after an available header fallback is rejected', async () => {
		server.setRoute('/file', { data: makeTestPayload(256) })
		webextEnv.setDownloadHandler(() => { throw new Error('filename must not contain illegal characters') })
		const task = await create({ filenameTemplate: '*name*', substituteFilename: '中文.zip',
			filenameMetadata: { name: '中文.zip', source: 'filename*', encoding: 'utf-8', decoded: true, fallbackName: 'backup.zip' } })
		await waitUntil(() => task.data.state === 'failed')
		assert.deepEqual(recorded.downloadCalls.map(c => c.filename), ['中文.zip', 'backup.zip'])
	})

})
