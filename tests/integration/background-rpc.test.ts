import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv, recorded } from '../helpers/webext-env.js'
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
		webextEnv.resetRecorded()
	})

	it('dispatches createTask, getTaskData, editTaskData, getTaskLog, and callTaskMethod via backgroundRemote', async () => {
		assert.equal(await backgroundRemote.isStorageAvailable(), true)
		assert.equal(await backgroundRemote.isConnectionAPIAvailable(), true)
		assert.equal(await backgroundRemote.getFallbackEncoding(), 'UTF-8')
		assert.equal(typeof (await backgroundRemote.isWebExtOOPDisabled()), 'boolean')

		const creation = await backgroundRemote.createTask({
			...TaskData.default(),
			url: 'https://example.com/archive.zip',
			filenameTemplate: '*name*',
			state: 'paused',
			maxThreads: 4,
			minChunkSize: 1024,
			maxRetries: 3,
		} as MultithreadedTaskData)
		assert.equal(creation.outcome, 'created')
		if (creation.outcome !== 'created') throw new Error('Task creation failed')
		const id = creation.taskId

		assert.equal(typeof id, 'number')
		const initData = await backgroundRemote.getEditDialogInitData(id)
		assert.ok(initData)
		assert.equal(initData.taskData?.filename, 'archive.zip')
		assert.equal(typeof initData.os, 'string')
		assert.equal(initData.fallbackEncoding, 'UTF-8')
		assert.equal(typeof initData.settings.maxThreads, 'number')

		const newInitData = await backgroundRemote.getEditDialogInitData()
		assert.equal(newInitData.taskData, undefined)
		assert.equal(newInitData.settings.maxThreads, initData.settings.maxThreads)

		const data = await backgroundRemote.getTaskData(id)
		assert.ok(data)
		assert.equal(data.filename, 'archive.zip')
		assert.equal(data.state, 'paused')
		assert.equal(data.submittedUrl, 'https://example.com/archive.zip')

		await backgroundRemote.editTaskData(id, { filenameTemplate: 'renamed.zip' })
		const updated = await backgroundRemote.getTaskData(id)
		assert.equal(updated?.filename, 'renamed.zip')
		assert.equal(updated?.submittedUrl, 'https://example.com/archive.zip')

		await backgroundRemote.editTaskData(id, { url: 'https://example.com/edited.zip' })
		assert.equal((await backgroundRemote.getTaskData(id))?.submittedUrl,
			'https://example.com/edited.zip')

		const logs = await backgroundRemote.getTaskLog(id, 0)
		assert.ok(Array.isArray(logs))

		await backgroundRemote.callTaskMethod(id, 'remove')
		assert.equal(await backgroundRemote.getTaskData(id), undefined)

		const helperStatus = await backgroundRemote.getHelperStatus()
		assert.equal(helperStatus.available, false)
	})

	it('retains the submitted URL when restoring a task whose effective URL was redirected', async () => {
		const originalUrl = 'https://example.com/start.zip?x=1#fragment'
		const redirectedUrl = 'https://cdn.example.com/final.zip?x=1'
		const task = await Task.create({
			...TaskData.default(),
			url: redirectedUrl,
			submittedUrl: originalUrl,
			state: 'paused',
		}, 9002)
		assert.equal(task.data.url, redirectedUrl)
		assert.equal(task.data.submittedUrl, originalUrl)
	})

	it('admits only one retained URL, reserves concurrent creation, and releases failed or removed URLs', async () => {
		const states = ['paused', 'queued', 'downloading', 'saving', 'failed', 'completed'] as const
		for (const [index, state] of states.entries()) {
			const url = `https://example.com/retained-${index}.zip`
			const existing = await Task.create({ ...TaskData.default(), url, state: 'paused' })
			;(existing.data as any).state = state
			assert.deepEqual(await Task.createAdmitted({
				...TaskData.default(), url: `${url}#different-fragment`, state: 'paused',
			}), { outcome: 'duplicate' })
		}

		const distinctQuery = await Task.createAdmitted({
			...TaskData.default(),
			url: 'https://example.com/query.zip?version=2',
			state: 'paused',
		})
		assert.equal(distinctQuery.outcome, 'created')

		const concurrentURL = 'https://example.com/concurrent.zip'
		const concurrent = await Promise.all([
			Task.createAdmitted({ ...TaskData.default(), url: concurrentURL, state: 'paused' }),
			Task.createAdmitted({ ...TaskData.default(), url: concurrentURL, state: 'paused' }),
		])
		assert.equal(concurrent.filter(v => v.outcome === 'created').length, 1)
		assert.equal(concurrent.filter(v => v.outcome === 'duplicate').length, 1)

		const retryURL = 'https://example.com/retry-after-init-failure.zip'
		const failure = await Task.createAdmitted({
			...TaskData.default(), url: retryURL, type: 'MissingTaskType', state: 'paused',
		})
		assert.equal(failure.outcome, 'failed')
		assert.equal((await Task.createAdmitted({
			...TaskData.default(), url: retryURL, state: 'paused',
		})).outcome, 'created')

		const removableURL = 'https://example.com/remove-and-readd.zip'
		const removable = await Task.create({
			...TaskData.default(), url: removableURL, state: 'paused',
		})
		removable.remove()
		assert.equal((await Task.createAdmitted({
			...TaskData.default(), url: removableURL, state: 'paused',
		})).outcome, 'created')

		const restoredDuplicate = await Task.create({
			...TaskData.default(), url: concurrentURL, state: 'paused',
		}, 9100)
		assert.ok(restoredDuplicate)
		assert.equal((await Task.createAdmitted({
			...TaskData.default(), url: concurrentURL, state: 'paused',
		})).outcome, 'duplicate')
	})

	it('returns per-item outcomes and sends one localized notification for duplicate batches', async () => {
		const existingURL = 'https://example.com/already-added.zip'
		const existing = await Task.create({ ...TaskData.default(), url: existingURL, state: 'paused' })
		let retainedUrlReads = 0
		Object.defineProperty(existing.data, 'submittedUrl', {
			get() { retainedUrlReads++; return existingURL },
		})
		const duplicateFree = await Task.createAdmittedBatch([
			{ ...TaskData.default(), url: 'https://example.com/fresh-a.zip', state: 'paused' },
			{ ...TaskData.default(), url: 'https://example.com/fresh-b.zip', state: 'paused' },
		])
		assert.deepEqual(duplicateFree.map(v => v.outcome), ['created', 'created'])
		assert.equal(retainedUrlReads, 1)
		assert.equal(recorded.notificationsCreateCalls.length, 0)

		const mixed = await Task.createAdmittedBatch([
			{ ...TaskData.default(), url: existingURL, state: 'paused' },
			{ ...TaskData.default(), url: 'https://example.com/repeated.zip', state: 'paused' },
			{ ...TaskData.default(), url: 'https://example.com/repeated.zip', state: 'paused' },
			{ ...TaskData.default(), url: 'https://example.com/fresh-c.zip', state: 'paused' },
		])
		assert.deepEqual(mixed.map(v => v.outcome), ['duplicate', 'created', 'duplicate', 'created'])
		assert.equal(recorded.notificationsCreateCalls.length, 1)
		assert.match(recorded.notificationsCreateCalls[0].message, /2/)
		assert.equal(/https?:\/\//.test(recorded.notificationsCreateCalls[0].message), false)
		assert.equal(recorded.notificationsCreateCalls[0].message.includes('already-added'), false)
		assert.equal(recorded.notificationsCreateCalls[0].message.includes('repeated'), false)

		const allDuplicates = await Task.createAdmittedBatch([
			{ ...TaskData.default(), url: existingURL, state: 'paused' },
		])
		assert.deepEqual(allDuplicates.map(v => v.outcome), ['duplicate'])
		assert.equal(recorded.notificationsCreateCalls.length, 2)

		const originalCreate = webextEnv.browser.notifications.create
		const originalError = console.error
		webextEnv.browser.notifications.create = async () => { throw new Error('notification-failed') }
		console.error = () => { }
		try {
			const stillReturned = await Task.createAdmittedBatch([
				{ ...TaskData.default(), url: existingURL, state: 'paused' },
			])
			assert.deepEqual(stillReturned.map(v => v.outcome), ['duplicate'])
		} finally {
			webextEnv.browser.notifications.create = originalCreate
			console.error = originalError
		}
	})

	it('cleans up only accepted manual imports in the background after the dialog closes', async () => {
		const duplicateUrl = 'https://example.com/duplicate-import.zip'
		await Task.create({ ...TaskData.default(), url: duplicateUrl, state: 'paused' })

		const dataList = [
			{ ...TaskData.default(), url: 'https://example.com/accepted-import.zip', state: 'paused' },
			{ ...TaskData.default(), url: duplicateUrl, state: 'paused' },
			{ ...TaskData.default(), url: 'https://example.com/failed-import.zip', state: 'paused', type: 'MissingTaskType' },
			{ ...TaskData.default(), url: 'https://example.com/keep-import.zip', state: 'paused' },
		]
		const sendMessage = webextEnv.browser.runtime.sendMessage
		let backgroundResponse: Promise<unknown> | undefined
		webextEnv.browser.runtime.sendMessage = message => {
			backgroundResponse = sendMessage(message)
			// The dialog closes while the background is working and never receives the reply.
			return new Promise(() => {})
		}
		try {
			void backgroundRemote.createTasks(dataList as MultithreadedTaskData[], [501, 502, 503, null])
		} finally {
			webextEnv.browser.runtime.sendMessage = sendMessage
		}
		assert.ok(backgroundResponse)
		assert.deepEqual(recorded.cancelCalls, [])
		await backgroundResponse
		assert.deepEqual(recorded.cancelCalls, [501])
		assert.deepEqual(recorded.eraseCalls, [{ id: 501 }])
	})

	it('keeps Firefox automatic imports until manager task creation is accepted', async () => {
		const originalCreateBatch = Task.createAdmittedBatch
		const submitted: any[] = []
		Task.createAdmittedBatch = (async dataList => {
			submitted.push(dataList[0])
			return [{
				outcome: dataList[0].url.endsWith('accepted.zip') ? 'created' :
					dataList[0].url.endsWith('duplicate.zip') ? 'duplicate' : 'failed',
				...(dataList[0].url.endsWith('accepted.zip') ? { taskId: 999 } : {}),
				...(dataList[0].url.endsWith('failed.zip') ? { error: 'creation failed' } : {}),
			}] as any
		}) as typeof Task.createAdmittedBatch
		try {
			await webextEnv.setStorage({ autoImportExtList: [{ id: 'source-extension', name: 'Source' }] })
			const handler = webextEnv.browser.downloads.onCreated
			for (const [id, name] of [
				[601, 'accepted'], [602, 'duplicate'], [603, 'failed'],
			] as const) {
				handler.dispatch({
					id,
					url: `https://example.com/${name}.zip`,
					filename: `/downloads/${name}.zip`,
					referrer: '',
					byExtensionId: 'source-extension',
				})
			}
			await new Promise(r => setTimeout(r, 0))
			assert.equal(submitted.length, 3)
			assert.deepEqual(recorded.cancelCalls, [601])
			assert.deepEqual(recorded.eraseCalls, [{ id: 601 }])
		} finally {
			Task.createAdmittedBatch = originalCreateBatch
			await webextEnv.setStorage({ autoImportExtList: [] })
		}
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
