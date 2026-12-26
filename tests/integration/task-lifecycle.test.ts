import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { webextEnv, recorded } from '../helpers/webext-env.js'
import { RangeServer, makeTestPayload } from '../helpers/range-server.js'
import { SimpleStorage } from '../../src/util/storage.js'
import { TaskData, MultithreadedTaskData } from '../../src/common/task-data.js'
import { DownloadHistory } from '../../src/background/download-history.js'

const omitReasons = (result: { outcome: string }) => result.outcome === 'duplicate' ? { outcome: 'duplicate' } : result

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

describe('Task & MultithreadedTask lifecycle integration', () => {
	const server = new RangeServer()
	let Task!: typeof import('../../src/background/task.js').Task
	let MultithreadedTask!: typeof import('../../src/background/multithreaded-task.js').MultithreadedTask
	let localSettings!: typeof import('../../src/background/settings.js').localSettings

	before(async () => {
		await server.start()

		// Seed storage & IndexedDB before importing Task so initialization exercises migration/cleanup
		await webextEnv.setStorage({
			removeCompletedTasksOnStart: true,
			removeFailedTasksOnStart: false,
			keepCompletedTasksContent: false,
			newTaskAtTop: true,
		})

		const tasksDB = await SimpleStorage.create('tasks')
		const createdDate = new Date()
		const historyBase = {
			host: 'startup.example', filename: 'startup.bin', totalSize: null,
			createdDate: createdDate.toISOString(), updatedDate: createdDate.toISOString(),
			completedDate: null, referrer: null, imported: false, importDate: null,
		}
		const retainedUrl = 'https://startup.example/retained-active.bin'
		const retainedHistoryId = await DownloadHistory.addEntry({
			...historyBase, url: retainedUrl, urlKey: retainedUrl, status: 'paused',
		})
		const orphanUrl = 'https://startup.example/orphan.bin'
		const orphanHistoryId = await DownloadHistory.addEntry({
			...historyBase, url: orphanUrl, urlKey: orphanUrl, status: 'downloading',
		})
		const failedUrl = 'https://startup.example/retained-failed.bin'
		const failedHistoryId = await DownloadHistory.addEntry({
			...historyBase, url: failedUrl, urlKey: failedUrl, status: 'paused',
		})
		await tasksDB.set(7, {
			type: 'MultithreadedTask', url: retainedUrl, submittedUrl: retainedUrl,
			filenameTemplate: 'retained.bin', state: 'paused', creationDate: createdDate,
			inum: 3, historyId: retainedHistoryId, storageAPI: 'SegmentedFile',
		})
		await tasksDB.set(8, {
			type: 'MultithreadedTask', url: failedUrl, submittedUrl: failedUrl,
			filenameTemplate: 'failed.bin', state: 'failed', creationDate: createdDate,
			inum: 4, historyId: failedHistoryId, storageAPI: 'SegmentedFile',
		})
		await tasksDB.set(5, {
			url: server.url('/legacy.bin'),
			filename: 'legacy-name.bin',
			state: 'paused',
			creationDate: new Date(),
			inum: 1,
			maxThreads: '4',
			minChunkSize: 1024,
			maxRetries: 5,
			totalSize: 2048,
			fileAccessId: 999,
		})
		await tasksDB.set(6, {
			type: 'MultithreadedTask',
			url: server.url('/done.bin'),
			filenameTemplate: 'done.bin',
			state: 'completed',
			creationDate: new Date(),
			inum: 2,
			maxThreads: 4,
			minChunkSize: 1024,
			maxRetries: 5,
			totalSize: 512,
			storageAPI: 'SegmentedFile',
		})
		tasksDB.close()

		const settingsMod = await import('../../src/background/settings.js')
		localSettings = settingsMod.localSettings
		const taskMod = await import('../../src/background/task.js')
		Task = taskMod.Task
		const mtMod = await import('../../src/background/multithreaded-task.js')
		MultithreadedTask = mtMod.MultithreadedTask
		await MultithreadedTask.initialization
		assert.equal((await DownloadHistory.getEntry(retainedHistoryId))?.status, 'paused')
		assert.equal((await DownloadHistory.getEntry(orphanHistoryId))?.status, 'failed')
		assert.equal((await DownloadHistory.getEntry(failedHistoryId))?.status, 'failed')
	})

	after(async () => {
		for (const t of [...(Task as any).list]) {
			t.remove()
		}
		await server.close()
		webextEnv.enableWebRequestFetchBridge(false)
	})

	afterEach(() => {
		server.clearRoutes()
		webextEnv.setDownloadHandler(undefined)
		webextEnv.resetRecorded()
	})

	it('loads and migrates persisted tasks on startup and removes completed tasks when configured', async () => {
		// Task 6 was completed and removeCompletedTasksOnStart was true, but seeded into download_history first
		assert.equal(Task.get(6), undefined)
		assert.equal(await DownloadHistory.hasDownloaded(server.url('/done.bin')), true)
		assert.equal(await Task.createAdmitted({
			...TaskData.default(), url: 'https://startup.example/orphan.bin', state: 'paused',
		}).then(result => result.outcome), 'created')
		assert.equal(await Task.createAdmitted({
			...TaskData.default(), url: 'https://startup.example/retained-active.bin', state: 'paused',
		}).then(result => result.outcome), 'duplicate')

		const migrated = Task.get(5)
		assert.ok(migrated)
		assert.ok(migrated.data.historyId)
		assert.equal(migrated.data.type, 'MultithreadedTask')
		assert.equal(migrated.data.filenameTemplate, 'legacy-name.bin')
		assert.equal(migrated.data.filename, 'legacy-name.bin')
		assert.equal(migrated.data.canResume, true)
		assert.equal(migrated.data.fileAccessId, undefined)
		assert.equal((migrated.data as MultithreadedTaskData).storageAPI, 'MutableFile')
		// Characterizes pre-existing migration defect in src/background/task.ts:41 (`typeof data === 'string'`):
		// string network option `'4'` is not coerced to number `4` during load.
		assert.equal((migrated.data as any).maxThreads, '4')
		const migratedHistoryId = migrated.data.historyId!
		migrated.remove()
		await new Promise(r => setTimeout(r, 20))
		assert.equal((await DownloadHistory.getEntry(migratedHistoryId))?.status, 'failed')
	})

	it('downloads multi-thread 206 payload, verifies SHA-256 checksum, and completes via browser.downloads', async () => {
		const payload = makeTestPayload(16 * 1024)
		const sha256 = createHash('sha256').update(payload).digest('hex')
		server.setRoute('/multi.bin', {
			data: payload,
			acceptRanges: true,
			chunkSize: 1024,
			contentDisposition: 'attachment; filename="multi-server.bin"',
		})

		let capturedBlobUrl = ''
		let assignedDownloadId = 0
		webextEnv.setDownloadHandler(opts => {
			capturedBlobUrl = opts.url
			assignedDownloadId = 42
			return assignedDownloadId
		})

		const task = await Task.create({
			...TaskData.default(),
			url: server.url('/multi.bin'),
			filenameTemplate: '*name*',
			storageAPI: 'SegmentedFile',
			maxThreads: 4,
			minChunkSize: 1, // 1 KiB
			maxRetries: 2,
			checksum: sha256,
		} as MultithreadedTaskData)

		// Wait until saving phase invokes browser.downloads.download
		await waitUntil(() => recorded.downloadCalls.length === 1)
		assert.equal(task.data.state, 'saving')
		assert.equal(task.data.canResume, true)
		assert.equal(task.data.totalSize, payload.length)
		assert.equal(task.data.filename, 'multi-server.bin')
		assert.ok(server.requests.some(r => typeof r.headers.range === 'string'))

		// Verify the assembled file matches the original payload byte-for-byte
		const blobRes = await fetch(capturedBlobUrl)
		const savedBytes = new Uint8Array(await blobRes.arrayBuffer())
		assert.deepEqual(savedBytes, payload)

		// Complete browser download
		webextEnv.events.downloadsOnChanged.dispatch({
			id: assignedDownloadId,
			state: { current: 'complete' },
		})
		await waitUntil(() => task.data.state === 'completed')
		assert.equal(task.data.fileAccessId, 42)
		assert.ok(task.data.completedDate instanceof Date)

		// Cleanup stops MultithreadedTask polling timer cleanly
		task.remove()
		assert.equal(Task.get(task.id), undefined)
	})

	it('falls back to single-connection 200 OK when Accept-Ranges is none', async () => {
		const payload = makeTestPayload(4096)
		server.setRoute('/no-range.bin', {
			data: payload,
			acceptRanges: false,
			chunkSize: 1024,
		})

		const task = await Task.create({
			...TaskData.default(),
			url: server.url('/no-range.bin'),
			filenameTemplate: 'single.bin',
			storageAPI: 'SegmentedFile',
			maxThreads: 4,
			minChunkSize: 1,
			maxRetries: 2,
		} as MultithreadedTaskData)

		await waitUntil(() => task.data.state === 'completed')
		assert.equal(task.data.canResume, false)
		assert.equal(task.data.totalSize, 4096)
		assert.equal(server.requests.length, 1)
		task.remove()
	})

	it('supports pause, editData, resume, and reset on a slow range download', async () => {
		const payload = makeTestPayload(8192)
		server.setRoute('/pausable.bin', {
			data: payload,
			acceptRanges: true,
			chunkSize: 1024,
			chunkDelayMs: 40,
		})

		const task = await Task.create({
			...TaskData.default(),
			url: server.url('/pausable.bin'),
			filenameTemplate: 'initial.bin',
			storageAPI: 'SegmentedFile',
			maxThreads: 2,
			minChunkSize: 1,
			maxRetries: 2,
		} as MultithreadedTaskData)

		// Wait until initial metadata arrives and connections start transferring
		await waitUntil(() => task.data.totalSize === 8192)
		task.pause()
		assert.equal(task.data.state, 'paused')

		task.editData({ filenameTemplate: 'edited-name.bin' })
		assert.equal(task.data.filename, 'edited-name.bin')

		// Resume and finish
		server.setRoute('/pausable.bin', {
			data: payload,
			acceptRanges: true,
			chunkSize: 2048,
		})
		task.start()
		await waitUntil(() => task.data.state === 'completed')
		assert.equal(task.data.filename, 'edited-name.bin')

		// Reset returns task to paused and clears totalSize and fileAccessId
		task.reset()
		assert.equal(task.data.state, 'paused')
		assert.equal(task.data.totalSize, undefined)
		assert.equal(task.data.fileAccessId, null)
		task.remove()
	})

	it('preserves captured tabTitle across Content-Disposition filename updates and editData', async () => {
		const payload = makeTestPayload(2048)
		server.setRoute('/download-endpoint', {
			data: payload,
			acceptRanges: true,
			chunkSize: 1024,
			contentDisposition: 'attachment; filename="archive.tar.gz"',
		})

		const task = await Task.create({
			...TaskData.default(),
			url: server.url('/download-endpoint'),
			tabTitle: 'Project Files',
			filenameTemplate: '%title - *name*',
			storageAPI: 'SegmentedFile',
			maxThreads: 1,
			minChunkSize: 1,
			maxRetries: 1,
		} as MultithreadedTaskData)

		await waitUntil(() => task.data.state === 'completed')
		assert.equal(task.data.filename, 'Project Files - archive.tar.gz')

		// Editing an editable task also keeps captured tabTitle
		task.reset()
		task.editData({ filenameTemplate: '%title/*name*' })
		assert.equal(task.data.filename, 'Project Files/archive.tar.gz')
		task.remove()
	})

	it('fails on checksum mismatch, browser download error, and browser download onErased', async () => {
		const payload = makeTestPayload(1024)
		server.setRoute('/bad-sum.bin', { data: payload })

		const badSumTask = await Task.create({
			...TaskData.default(),
			url: server.url('/bad-sum.bin'),
			filenameTemplate: 'bad-sum.bin',
			storageAPI: 'SegmentedFile',
			maxThreads: 1,
			minChunkSize: 1,
			maxRetries: 0,
			checksum: '0'.repeat(64),
		} as MultithreadedTaskData)
		await waitUntil(() => badSumTask.data.state === 'failed')
		assert.notEqual(badSumTask.data.finalizationReady, true)
		badSumTask.editData({ checksum: '' })
		assert.equal(badSumTask.data.checksum, '')
		badSumTask.remove()

		// browser.downloads.onChanged error
		server.setRoute('/dl-err.bin', { data: payload })
		let nextId = 100
		webextEnv.setDownloadHandler(() => ++nextId)

		const dlErrTask = await Task.create({
			...TaskData.default(),
			url: server.url('/dl-err.bin'),
			filenameTemplate: 'dl-err.bin',
			storageAPI: 'SegmentedFile',
			maxThreads: 1,
			minChunkSize: 1,
			maxRetries: 0,
		} as MultithreadedTaskData)
		await waitUntil(() => recorded.downloadCalls.length === 1)
		await new Promise(r => setTimeout(r, 10))
		webextEnv.events.downloadsOnChanged.dispatch({
			id: 101,
			error: { current: 'FILE_FAILED' },
		})
		await waitUntil(() => dlErrTask.data.state === 'failed')
		dlErrTask.remove()

		// browser.downloads.onErased
		const erasedTask = await Task.create({
			...TaskData.default(),
			url: server.url('/dl-err.bin'),
			filenameTemplate: 'erased.bin',
			storageAPI: 'SegmentedFile',
			maxThreads: 1,
			minChunkSize: 1,
			maxRetries: 0,
		} as MultithreadedTaskData)
		await waitUntil(() => recorded.downloadCalls.length === 2)
		await new Promise(r => setTimeout(r, 10))
		webextEnv.events.downloadsOnErased.dispatch(102)
		await waitUntil(() => erasedTask.data.state === 'failed')
		erasedTask.remove()
	})

	it('persists both submitted and redirected URLs on live download completion and blocks both after removal', async () => {
		const payload = makeTestPayload(4096)
		server.setRoute('/redirect-source', {
			redirectTo: server.url('/redirect-final.bin'),
		})
		server.setRoute('/redirect-final.bin', {
			data: payload,
			acceptRanges: true,
			chunkSize: 1024,
		})

		const sourceUrl = server.url('/redirect-source')
		const finalUrl = server.url('/redirect-final.bin')
		const created = await Task.createAdmitted({
			...TaskData.default(),
			url: sourceUrl,
			filenameTemplate: 'redirect-final.bin',
			storageAPI: 'SegmentedFile',
			maxThreads: 2,
			minChunkSize: 1,
			maxRetries: 1,
		} as MultithreadedTaskData)
		assert.equal(created.outcome, 'created')
		if (created.outcome !== 'created') throw new Error('expected created')
		const task = Task.get(created.taskId)!

		await waitUntil(() => task.data.state === 'completed')
		assert.equal(task.data.submittedUrl, sourceUrl)
		assert.equal(task.data.url, finalUrl)

		// Remove completed task from panel; history still blocks both original and redirected URLs
		task.remove()
		assert.equal(Task.get(task.id), undefined)
		assert.equal(await DownloadHistory.hasDownloaded(sourceUrl), true)
		assert.equal(await DownloadHistory.hasDownloaded(finalUrl), true)
		assert.deepEqual(await Task.createAdmitted({
			...TaskData.default(), url: sourceUrl, state: 'paused',
		}).then(omitReasons), { outcome: 'duplicate' })
		assert.deepEqual(await Task.createAdmitted({
			...TaskData.default(), url: finalUrl, state: 'paused',
		}).then(omitReasons), { outcome: 'duplicate' })
	})
})
