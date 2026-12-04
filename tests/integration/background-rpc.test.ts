import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import '../helpers/webext-env.js'
import { registerRemoteHandler, remoteProxy } from '../../src/util/webext/remote.js'
import { backgroundRemote } from '../../src/common/common.js'
import { TaskData, MultithreadedTaskData } from '../../src/common/task-data.js'

describe('BackgroundRemote & registerRemoteHandler / remoteProxy integration', () => {
	let Task!: typeof import('../../src/background/task.js').Task

	before(async () => {
		// Importing background.ts initializes init.ts, multithreaded-task.ts, monitor.ts, and registers BackgroundRemote
		await import('../../src/background/background.js')
		const taskMod = await import('../../src/background/task.js')
		Task = taskMod.Task
		await Task.initialization
	})

	after(() => {
		for (const t of [...(Task as any).list]) {
			t.remove()
		}
	})

	afterEach(() => {
		for (const t of [...(Task as any).list]) {
			t.remove()
		}
	})

	it('dispatches createTask, getTaskData, editTaskData, getTaskLog, and callTaskMethod via backgroundRemote', async () => {
		assert.equal(await backgroundRemote.isStorageAvailable(), true)
		assert.equal(await backgroundRemote.isConnectionAPIAvailable(), true)
		assert.equal(await backgroundRemote.getFallbackEncoding(), 'UTF-8')
		assert.equal(typeof (await backgroundRemote.isWebExtOOPDisabled()), 'boolean')

		const id = await backgroundRemote.createTask({
			...TaskData.default(),
			url: 'https://example.com/archive.zip',
			filenameTemplate: '*name*',
			state: 'paused',
			maxThreads: 4,
			minChunkSize: 1024,
			maxRetries: 3,
		} as MultithreadedTaskData)

		assert.equal(typeof id, 'number')
		const data = await backgroundRemote.getTaskData(id)
		assert.ok(data)
		assert.equal(data.filename, 'archive.zip')
		assert.equal(data.state, 'paused')

		await backgroundRemote.editTaskData(id, { filenameTemplate: 'renamed.zip' })
		const updated = await backgroundRemote.getTaskData(id)
		assert.equal(updated?.filename, 'renamed.zip')

		const logs = await backgroundRemote.getTaskLog(id, 0)
		assert.ok(Array.isArray(logs))

		await backgroundRemote.callTaskMethod(id, 'remove')
		assert.equal(await backgroundRemote.getTaskData(id), undefined)

		const helperStatus = await backgroundRemote.getHelperStatus()
		assert.equal(helperStatus.available, false)
	})

	it('handles unknown methods, disconnected receivers, and handler errors in remoteProxy', async () => {
		class SampleHandler {
			add(a: number, b: number) { return a + b }
			async failAsync() { throw new Error('rpc-boom') }
		}

		const reg = registerRemoteHandler(new SampleHandler())
		try {
			const proxy = remoteProxy<SampleHandler & { missingMethod(): Promise<unknown> }>('SampleHandler')
			assert.equal(await proxy.add(20, 22), 42)

			// Unknown method returns undefined from listener -> sendMessage rejects with receiving-end error -> remoteProxy returns undefined
			assert.equal(await proxy.missingMethod(), undefined)

			// Real errors thrown inside a registered handler propagate to caller
			await assert.rejects(proxy.failAsync(), { message: 'rpc-boom' })
		} finally {
			reg.destroy()
		}

		// After destroy() (disconnected receiver), remoteProxy swallows receiving-end error and returns undefined
		const disconnected = remoteProxy<SampleHandler>('SampleHandler')
		assert.equal(await disconnected.add(1, 2), undefined)
	})
})
