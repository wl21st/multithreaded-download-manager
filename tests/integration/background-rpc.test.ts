import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv, recorded } from '../helpers/webext-env.js'
import { registerRemoteHandler, remoteProxy } from '../../src/util/webext/remote.js'
import { backgroundRemote } from '../../src/common/common.js'
import { TaskData, MultithreadedTaskData } from '../../src/common/task-data.js'
import { DownloadHistory } from '../../src/background/download-history.js'

const omitReasons = <T extends { outcome: string }>(result: T | undefined) => result?.outcome === 'duplicate' ? { outcome: 'duplicate' } : result

describe('BackgroundRemote & registerRemoteHandler / remoteProxy integration', () => {
	let Task!: typeof import('../../src/background/task.js').Task
	const isDuplicateUrl = async (data: { url: string }) => (await Task.duplicateReasons(data)).length > 0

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

	afterEach(async () => {
		for (const t of [...(Task as any).list]) {
			t.remove()
		}
		await DownloadHistory.clear()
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

	it('blocks active tasks and downloaded history, allows re-adding failed URLs, and handles history override', async () => {
		const activeStates = ['paused', 'queued', 'downloading', 'saving'] as const
		for (const [index, state] of activeStates.entries()) {
			const url = `https://example.com/retained-${index}.zip`
			const existing = await Task.create({ ...TaskData.default(), url, state: 'paused' })
			;(existing.data as any).state = state
			assert.deepEqual(await Task.createAdmitted({
				...TaskData.default(), url: `${url}#different-fragment`, state: 'paused',
			}).then(omitReasons), { outcome: 'duplicate' })
			// Active tasks are blocked even when ignoreHistory is true
			assert.deepEqual(await Task.createAdmitted({
				...TaskData.default(), url, state: 'paused',
			}, { ignoreHistory: true }).then(omitReasons), { outcome: 'duplicate' })
		}

		// Failed-only URL can be re-added while keeping existing failed row intact
		const failedOnlyUrl = 'https://example.com/failed-only.zip'
		const failedTask = await Task.create({ ...TaskData.default(), url: failedOnlyUrl, state: 'paused' })
		;(failedTask as any).update({ state: 'failed', error: 'network error' })
		const retryCreated = await Task.createAdmitted({
			...TaskData.default(), url: failedOnlyUrl, state: 'paused',
		})
		assert.equal(retryCreated.outcome, 'created')
		assert.ok(Task.get(failedTask.id))
		assert.equal(Task.get(failedTask.id)?.data.state, 'failed')

		// Completed task removed from panel still blocks non-override re-add via download_history
		const completedUrl = 'https://example.com/completed-history.zip'
		const completedTask = await Task.create({ ...TaskData.default(), url: completedUrl, state: 'paused' })
		;(completedTask as any).update({ state: 'completed', completedDate: new Date() })
		const completedHistoryId = completedTask.data.historyId!
		assert.ok(completedHistoryId)
		completedTask.remove()
		assert.equal(Task.get(completedTask.id), undefined)
		assert.equal(await DownloadHistory.hasDownloaded(completedUrl), true)
		assert.deepEqual(await Task.createAdmitted({
			...TaskData.default(), url: `${completedUrl}#new-frag`, state: 'paused',
		}).then(omitReasons), { outcome: 'duplicate' })

		// Override creates a new task and emits one clear notification without raw URL text
		webextEnv.resetRecorded()
		const [overrideResult] = await Task.createAdmittedBatch([{
			...TaskData.default(), url: completedUrl, state: 'paused',
		}], { ignoreHistory: true })
		assert.equal(overrideResult.outcome, 'created')
		if (overrideResult.outcome === 'created') {
			assert.equal(overrideResult.historyOverridden, true)
			const overrideTask = Task.get(overrideResult.taskId)!
			assert.notEqual(overrideTask.data.historyId, completedHistoryId)
			// Override failing does NOT erase prior downloaded record
			;(overrideTask as any).update({ state: 'failed', error: 'override failed' })
			overrideTask.remove()
			assert.equal(await DownloadHistory.hasDownloaded(completedUrl), true)
		}
		assert.equal(recorded.notificationsCreateCalls.length, 1)
		assert.match(recorded.notificationsCreateCalls[0].message, /1/)
		assert.equal(/https?:\/\//.test(recorded.notificationsCreateCalls[0].message), false)
		assert.equal(recorded.notificationsCreateCalls[0].message.includes('completed-history'), false)

		// Fresh URL with ignoreHistory emits NO override notification
		webextEnv.resetRecorded()
		const freshOverride = await Task.createAdmittedBatch([{
			...TaskData.default(), url: 'https://example.com/brand-new-override.zip', state: 'paused',
		}], { ignoreHistory: true })
		assert.equal(freshOverride[0].outcome, 'created')
		if (freshOverride[0].outcome === 'created') {
			assert.equal(freshOverride[0].historyOverridden, undefined)
		}
		assert.equal(recorded.notificationsCreateCalls.length, 0)

		// Deleting downloaded row from history makes URL eligible again even if completed task stays in panel
		const retainedCompletedUrl = 'https://example.com/retained-completed.zip'
		const retainedCompleted = await Task.create({ ...TaskData.default(), url: retainedCompletedUrl, state: 'paused' })
		;(retainedCompleted as any).update({ state: 'completed', completedDate: new Date() })
		assert.deepEqual(await Task.createAdmitted({
			...TaskData.default(), url: retainedCompletedUrl, state: 'paused',
		}).then(omitReasons), { outcome: 'duplicate' })
		await DownloadHistory.deleteItems([retainedCompleted.data.historyId!])
		assert.equal((await Task.createAdmitted({
			...TaskData.default(), url: retainedCompletedUrl, state: 'paused',
		})).outcome, 'created')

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

		// Concurrent override submissions against downloaded history also create at most one task
		const concurrentOverride = await Promise.all([
			Task.createAdmitted({ ...TaskData.default(), url: completedUrl, state: 'paused' }, { ignoreHistory: true }),
			Task.createAdmitted({ ...TaskData.default(), url: completedUrl, state: 'paused' }, { ignoreHistory: true }),
		])
		assert.equal(concurrentOverride.filter(v => v.outcome === 'created').length, 1)
		assert.equal(concurrentOverride.filter(v => v.outcome === 'duplicate').length, 1)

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
		const removableHistoryId = removable.data.historyId!
		removable.remove()
		await new Promise(r => setTimeout(r, 10))
		assert.equal((await DownloadHistory.getEntry(removableHistoryId))?.status, 'failed')
		assert.equal((await Task.createAdmitted({
			...TaskData.default(), url: removableURL, state: 'paused',
		})).outcome, 'created')

		// Removing a failed task whose history row stayed stuck in a blocking status repairs it
		const stuckFailedURL = 'https://example.com/stuck-failed-history.zip'
		const stuckFailed = await Task.create({
			...TaskData.default(), url: stuckFailedURL, state: 'downloading',
		})
		const stuckHistoryId = stuckFailed.data.historyId!
		;(stuckFailed.data as any).state = 'failed'
		assert.equal((await DownloadHistory.getEntry(stuckHistoryId))?.status, 'downloading')
		assert.equal((await Task.createAdmitted({
			...TaskData.default(), url: stuckFailedURL, state: 'paused',
		})).outcome, 'duplicate')
		stuckFailed.remove()
		assert.equal((await DownloadHistory.getEntry(stuckHistoryId))?.status, 'failed')
		assert.equal((await Task.createAdmitted({
			...TaskData.default(), url: stuckFailedURL, state: 'paused',
		})).outcome, 'created')

		const restoredDuplicate = await Task.create({
			...TaskData.default(), url: concurrentURL, state: 'paused',
		}, 9100)
		assert.ok(restoredDuplicate)
		assert.equal((await Task.createAdmitted({
			...TaskData.default(), url: concurrentURL, state: 'paused',
		})).outcome, 'duplicate')
	})

	it('exposes download history RPC methods and forwards ignoreHistory via createTasks', async () => {
		const summary = await backgroundRemote.importDownloadHistoryCsv(
			'url,status\nhttps://rpc.example/done.zip,downloaded\nhttps://rpc.example/fail.zip,failed',
		)
		assert.deepEqual(summary, { imported: 2, skippedDuplicates: 0, invalid: 0 })

		const queried = await backgroundRemote.queryDownloadHistory({ source: 'imported' })
		assert.equal(queried?.total, 2)
		const fetched = await backgroundRemote.getDownloadHistoryByIds(queried!.allIds)
		assert.equal(fetched?.length, 2)

		// Non-override createTasks blocks downloaded URL, admits failed URL
		const blocked = await backgroundRemote.createTasks([
			{ ...TaskData.default(), url: 'https://rpc.example/done.zip', state: 'paused' } as MultithreadedTaskData,
			{ ...TaskData.default(), url: 'https://rpc.example/fail.zip', state: 'paused' } as MultithreadedTaskData,
		])
		assert.equal(blocked[0].outcome, 'duplicate')
		assert.equal(blocked[1].outcome, 'created')

		// Override createTasks admits downloaded URL with historyOverridden: true
		const overridden = await backgroundRemote.createTasks(
			[{ ...TaskData.default(), url: 'https://rpc.example/done.zip', state: 'paused' } as MultithreadedTaskData],
			undefined,
			{ ignoreHistory: true },
		)
		assert.equal(overridden[0].outcome, 'created')
		if (overridden[0].outcome === 'created') {
			assert.equal(overridden[0].historyOverridden, true)
		}

		await backgroundRemote.deleteDownloadHistoryItems([queried!.allIds[0]])
		assert.equal((await backgroundRemote.queryDownloadHistory({ source: 'imported' }))?.total, 1)

		await backgroundRemote.clearDownloadHistory()
		assert.equal((await backgroundRemote.queryDownloadHistory())?.total, 0)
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

	it('names the exact reason in the notification for a direct context-menu download skip', async () => {
		const { handleWebpageMenuAction } = await import('../../src/background/webpage-menu.js')
		const { M } = await import('../../src/util/webext/i18n.js')
		const pausedUrl = 'https://example.com/direct-menu-paused.zip'
		await Task.create({ ...TaskData.default(), url: pausedUrl, state: 'paused' })
		webextEnv.resetRecorded()

		const outcome = await handleWebpageMenuAction(
			'download',
			{ linkUrl: pausedUrl },
			{ id: 5, url: 'https://page.example/article' },
			{
				openPanelIn: async () => undefined,
				openPopupWindow: async () => undefined,
				getURL: path => path,
				createTask: data => Task.createAdmittedBatch([data]).then(results => results[0]),
			},
		)

		const reasons = [
			M('duplicateReasonTaskPaused'),
			M('duplicateReasonHistory', M('historyStatusPaused')),
		]
		assert.deepEqual(outcome, { outcome: 'task-duplicate', reasons })
		assert.equal(recorded.notificationsCreateCalls.length, 1)
		const message: string = recorded.notificationsCreateCalls[0].message
		for (const reason of reasons) assert.ok(message.includes(reason), reason)
		assert.equal(/https?:\/\//.test(message), false)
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

	it('blocks redirect duplicates across submittedUrl and final url in both active queue and history', async () => {
		const submitted = 'https://redirect.example/dl?id=7'
		const finalUrl = 'https://cdn.redirect.example/assets/archive.zip'

		// Task starts with submitted URL, then redirects to finalUrl while active
		const activeTask = await Task.create({
			...TaskData.default(),
			url: submitted,
			submittedUrl: submitted,
			state: 'paused',
		})
		;(activeTask as any).update({ url: finalUrl })

		assert.deepEqual(await Task.createAdmitted({
			...TaskData.default(), url: submitted, state: 'paused',
		}).then(omitReasons), { outcome: 'duplicate' })
		assert.deepEqual(await Task.createAdmitted({
			...TaskData.default(), url: finalUrl, state: 'paused',
		}).then(omitReasons), { outcome: 'duplicate' })
		assert.deepEqual(await Task.createAdmitted({
			...TaskData.default(), url: finalUrl, submittedUrl: 'https://other.example/jump', state: 'paused',
		}).then(omitReasons), { outcome: 'duplicate' })

		// After completion and removal from panel, both submitted and final URLs stay blocked via history
		;(activeTask as any).update({ state: 'completed', completedDate: new Date() })
		activeTask.remove()
		assert.equal(Task.get(activeTask.id), undefined)

		assert.deepEqual(await Task.createAdmitted({
			...TaskData.default(), url: submitted, state: 'paused',
		}).then(omitReasons), { outcome: 'duplicate' })
		assert.deepEqual(await Task.createAdmitted({
			...TaskData.default(), url: finalUrl, state: 'paused',
		}).then(omitReasons), { outcome: 'duplicate' })
		assert.deepEqual(await Task.createAdmitted({
			...TaskData.default(), url: finalUrl, submittedUrl: 'https://third.example/jump', state: 'paused',
		}).then(omitReasons), { outcome: 'duplicate' })

		// Direct task in queue is also blocked when an incoming redirected submission resolves to it
		const directFinal = 'https://cdn.redirect.example/direct.bin'
		const directTask = await Task.create({ ...TaskData.default(), url: directFinal, state: 'paused' })
		;(directTask.data as any).state = 'queued'
		assert.deepEqual(await Task.createAdmitted({
			...TaskData.default(),
			url: directFinal,
			submittedUrl: 'https://redirect.example/to-direct',
			state: 'paused',
		}).then(omitReasons), { outcome: 'duplicate' })
	})

	it('normalizes URL parts per spec for admission and blocks queued/downloading/paused DB entries', async () => {
		const normalizedTask = await Task.create({
			...TaskData.default(),
			url: 'https://example.com/files/~user/doc%3A1.zip?a=1&b=2',
			state: 'paused',
		})
		;(normalizedTask.data as any).state = 'queued'

		assert.deepEqual(await Task.createAdmitted({
			...TaskData.default(),
			url: 'HTTPS://EXAMPLE.COM:443/dir/../files/%7euser/doc%3a1.zip?a=1&b=2#top',
			state: 'paused',
		}).then(omitReasons), { outcome: 'duplicate' })

		// Different query order remains eligible per spec
		assert.equal((await Task.createAdmitted({
			...TaskData.default(),
			url: 'https://example.com/files/~user/doc%3A1.zip?b=2&a=1',
			state: 'paused',
		})).outcome, 'created')

		// DB entries with queued, downloading, and paused statuses block unless overridden; failed is allowed
		await backgroundRemote.importDownloadHistoryCsv([
			'url,status',
			'https://db.example/queued.bin,queued',
			'https://db.example/downloading.bin,downloading',
			'https://db.example/paused.bin,paused',
			'https://db.example/failed.bin,failed',
		].join('\n'))

		for (const status of ['queued', 'downloading', 'paused'] as const) {
			const url = `https://db.example/${status}.bin`
			assert.deepEqual(await Task.createAdmitted({
				...TaskData.default(), url, state: 'paused',
			}).then(omitReasons), { outcome: 'duplicate' })
			const overridden = await Task.createAdmitted({
				...TaskData.default(), url, state: 'paused',
			}, { ignoreHistory: true })
			assert.equal(overridden.outcome, 'created')
			if (overridden.outcome === 'created') {
				assert.equal(overridden.historyOverridden, true)
			}
		}

		const failedCreated = await Task.createAdmitted({
			...TaskData.default(), url: 'https://db.example/failed.bin', state: 'paused',
		})
		assert.equal(failedCreated.outcome, 'created')

		// Removing an incomplete task immediately allows re-adding without waiting on a timer
		const instantUrl = 'https://instant.example/remove-and-readd.bin'
		const created = await Task.createAdmitted({
			...TaskData.default(), url: instantUrl, state: 'paused',
		})
		assert.equal(created.outcome, 'created')
		if (created.outcome === 'created') {
			Task.get(created.taskId)!.remove()
		}
		assert.equal((await Task.createAdmitted({
			...TaskData.default(), url: instantUrl, state: 'paused',
		})).outcome, 'created')
	})

	it('recovers completed history persistence after transient write errors and protects unpersisted completed tasks', async () => {
		const origRecordCreated = DownloadHistory.recordTaskCreated.bind(DownloadHistory)
		const origSyncUpdate = DownloadHistory.syncTaskUpdate.bind(DownloadHistory)
		const origError = console.error
		console.error = () => { }
		try {
			// Case 1: recordTaskCreated fails at creation, then DB recovers before completion -> lazy seed persists 'downloaded'
			const recoveredUrl = 'https://persist.example/recovered.zip'
			DownloadHistory.recordTaskCreated = async () => { throw new Error('transient create failure') }
			const task1 = await Task.create({ ...TaskData.default(), url: recoveredUrl, state: 'paused' })
			assert.equal(task1.data.historyId, undefined)

			DownloadHistory.recordTaskCreated = origRecordCreated
			;(task1 as any).update({ state: 'completed', completedDate: new Date() })
			assert.equal(await DownloadHistory.hasDownloaded(recoveredUrl), true)
			assert.ok(task1.data.historyId)
			task1.remove()
			assert.deepEqual(await Task.createAdmitted({
				...TaskData.default(), url: recoveredUrl, state: 'paused',
			}).then(omitReasons), { outcome: 'duplicate' })

			// Case 2: syncTaskUpdate fails on completion -> unpersisted completed task in panel still blocks duplicates
			const failedSyncUrl = 'https://persist.example/sync-failed.zip'
			const task2 = await Task.create({ ...TaskData.default(), url: failedSyncUrl, state: 'paused' })
			// Mark initial history row failed so history DB alone wouldn't block if unpersisted guard didn't exist
			await DownloadHistory.updateEntry(task2.data.historyId!, { status: 'failed' })
			DownloadHistory.syncTaskUpdate = async () => { throw new Error('sync write failed') }
			;(task2 as any).update({ state: 'completed', completedDate: new Date() })
			await DownloadHistory.flushPendingWrites()

			assert.deepEqual(await Task.createAdmitted({
				...TaskData.default(), url: failedSyncUrl, state: 'paused',
			}).then(omitReasons), { outcome: 'duplicate' })
		} finally {
			DownloadHistory.recordTaskCreated = origRecordCreated
			DownloadHistory.syncTaskUpdate = origSyncUpdate
			console.error = origError
		}
	})

	it('converges history state on the next sync after a transient write failure', async () => {
		const origSyncUpdate = DownloadHistory.syncTaskUpdate.bind(DownloadHistory)
		const origError = console.error
		console.error = () => { }
		try {
			const url = 'https://persist.example/converge.zip'
			const task = await Task.create({ ...TaskData.default(), url, state: 'downloading' })
			const historyId = task.data.historyId!
			DownloadHistory.syncTaskUpdate = async () => { throw new Error('sync write failed') }
			;(task as any).update({ state: 'failed', error: 'err' })
			await DownloadHistory.flushPendingWrites()
			assert.equal((await DownloadHistory.getEntry(historyId))?.status, 'downloading')

			DownloadHistory.syncTaskUpdate = origSyncUpdate
			;(task as any).update({ filename: 'converged.zip' })
			await DownloadHistory.flushPendingWrites()
			assert.equal((await DownloadHistory.getEntry(historyId))?.status, 'failed')
			task.remove()
		} finally {
			DownloadHistory.syncTaskUpdate = origSyncUpdate
			console.error = origError
		}
	})

	it('lets one explicit override admit a duplicate past a retained task without touching it', async () => {
		const url = 'https://example.com/explicit-override.zip'
		const existing = await Task.create({ ...TaskData.default(), url, state: 'paused' })
		const [overridden] = await Task.createAdmittedBatch([{
			...TaskData.default(), url, state: 'paused',
		}], { overrideDuplicates: true })
		assert.equal(overridden.outcome, 'created')
		assert.equal(Task.get(existing.id)?.data.state, 'paused')
		assert.equal(Task.get(existing.id)?.data.url, url)
	})

	it('prevents editing a task URL to a duplicate in the active queue or download history', async () => {
		const activeUrl = 'https://edit-dup.example/active.zip'
		const completedUrl = 'https://edit-dup.example/completed.zip'
		const failedUrl = 'https://edit-dup.example/failed.zip'
		const editableUrl = 'https://edit-dup.example/editable.zip'

		const activeTask = await Task.create({ ...TaskData.default(), url: activeUrl, state: 'paused' })
		;(activeTask.data as any).state = 'queued'
		const completedTask = await Task.create({ ...TaskData.default(), url: completedUrl, state: 'paused' })
		;(completedTask as any).update({ state: 'completed', completedDate: new Date() })
		completedTask.remove()

		const failedTask = await Task.create({ ...TaskData.default(), url: failedUrl, state: 'paused' })
		;(failedTask as any).update({ state: 'failed', error: 'err' })

		const editable = await Task.create({ ...TaskData.default(), url: editableUrl, state: 'paused' })

		// Synchronous editData blocks active queue collision
		assert.equal(editable.editData({ url: `${activeUrl}#frag` }), false)
		assert.equal(editable.data.url, editableUrl)

		// RPC editTaskData blocks active queue collision and notifies once
		webextEnv.resetRecorded()
		const activeRes = await backgroundRemote.editTaskData(editable.id, { url: activeUrl })
		assert.equal(activeRes?.outcome, 'duplicate')
		if (activeRes?.outcome === 'duplicate') assert.ok(activeRes.reasons.some(reason => reason.kind === 'task'))
		assert.equal(editable.data.url, editableUrl)
		assert.equal(recorded.notificationsCreateCalls.length, 1)

		// RPC editTaskData blocks downloaded history collision
		webextEnv.resetRecorded()
		const histRes = await backgroundRemote.editTaskData(editable.id, { url: completedUrl })
		assert.equal(histRes?.outcome, 'duplicate')
		if (histRes?.outcome === 'duplicate') assert.ok(histRes.reasons.some(reason => reason.kind === 'history'))
		assert.equal(editable.data.url, editableUrl)
		assert.equal(recorded.notificationsCreateCalls.length, 1)

		// Editing same normalized URL or metadata succeeds without self-collision
		const sameUrlRes = await backgroundRemote.editTaskData(editable.id, {
			url: 'HTTPS://EDIT-DUP.EXAMPLE:443/editable.zip#newfrag',
			filenameTemplate: 'renamed.zip',
		})
		assert.deepEqual(sameUrlRes, { outcome: 'updated' })
		assert.equal(editable.data.filename, 'renamed.zip')

		// Editing URL to a failed-only URL is allowed
		const toFailedRes = await backgroundRemote.editTaskData(editable.id, { url: failedUrl })
		assert.deepEqual(toFailedRes, { outcome: 'updated' })
		assert.equal(editable.data.url, failedUrl)
	})

	it('applies a history-only override when editing to a downloaded URL with ignoreHistory, but still refuses a live task URL', async () => {
		const liveUrl = 'https://edit-override.example/live.zip'
		const doneUrl = 'https://edit-override.example/done.zip'
		await Task.create({ ...TaskData.default(), url: liveUrl, state: 'paused' })
		const completedTask = await Task.create({ ...TaskData.default(), url: doneUrl, state: 'paused' })
		;(completedTask as any).update({ state: 'completed', completedDate: new Date() })
		completedTask.remove()
		const editable = await Task.create({ ...TaskData.default(), url: 'https://edit-override.example/editable.zip', state: 'paused' })

		const blocked = await backgroundRemote.editTaskData(editable.id, { url: doneUrl })
		assert.equal(blocked?.outcome, 'duplicate')

		const overridden = await backgroundRemote.editTaskData(editable.id, { url: doneUrl }, { ignoreHistory: true })
		assert.deepEqual(overridden, { outcome: 'updated' })
		assert.equal(editable.data.url, doneUrl)

		const liveRes = await backgroundRemote.editTaskData(editable.id, { url: liveUrl }, { ignoreHistory: true })
		assert.equal(liveRes?.outcome, 'duplicate')
		assert.equal(editable.data.url, doneUrl)
	})

	it('preserves original incoming URLs while matching repeated-? query variants as duplicates when ON (R5, I1–I2, I4–I7)', async () => {
		const warnings: string[] = []
		const origWarn = console.warn
		console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')) }
		try {
			const cleanUrl = 'https://example.com/dl/1?submit=1'
			const compoundedUrl = 'https://example.com/dl/1?submit=1?submit=1'
			const tripleUrl = 'https://example.com/dl/1?submit=1?submit=1?submit=1'

			// I7 (ON): queue task and history preserve raw incoming URL; normalizedUrlKey is collapsed
			const created = await Task.createAdmitted({
				...TaskData.default(),
				url: compoundedUrl,
				state: 'paused',
			})
			assert.equal(created.outcome, 'created')
			if (created.outcome !== 'created') return
			const task = Task.get(created.taskId)!
			assert.equal(task.data.url, compoundedUrl)
			assert.equal(task.data.submittedUrl, compoundedUrl)
			assert.equal(warnings.length, 0)

			const histRow = await DownloadHistory.getEntry(task.data.historyId!)
			assert.equal(histRow?.url, compoundedUrl)
			assert.equal(histRow?.urlKey, compoundedUrl)
			assert.equal(histRow?.normalizedUrlKey, cleanUrl)

			// Subsequent single and triple variants are duplicates
			assert.deepEqual(await Task.createAdmitted({
				...TaskData.default(), url: cleanUrl, state: 'paused',
			}).then(omitReasons), { outcome: 'duplicate' })
			assert.deepEqual(await Task.createAdmitted({
				...TaskData.default(), url: tripleUrl, state: 'paused',
			}).then(omitReasons), { outcome: 'duplicate' })

			// isDuplicateUrl matches repeated-query variants
			assert.equal(await isDuplicateUrl({ url: cleanUrl }), true)
			assert.equal(await isDuplicateUrl({ url: compoundedUrl }), true)

			// Editing another task to the single or compounded URL detects the duplicate
			const other = await Task.create({
				...TaskData.default(),
				url: 'https://example.com/dl/2',
				state: 'paused',
			})
			const editDup = await backgroundRemote.editTaskData(other.id, { url: cleanUrl })
			assert.equal(editDup?.outcome, 'duplicate')
			assert.equal(other.data.url, 'https://example.com/dl/2')

			// Editing to a new compounded URL preserves the original URL
			const editRaw = await backgroundRemote.editTaskData(other.id, {
				url: 'https://example.com/dl/3?click=1?click=1',
			})
			assert.deepEqual(editRaw, { outcome: 'updated' })
			assert.equal(other.data.url, 'https://example.com/dl/3?click=1?click=1')
			assert.equal(other.data.submittedUrl, 'https://example.com/dl/3?click=1?click=1')

			// I1: seeded legacy downloaded history row D blocks S with no new row created
			const legacyD = 'https://legacy.example/dl?click=1?click=1'
			const legacyS = 'https://legacy.example/dl?click=1'
			await DownloadHistory.addEntry({
				urlKey: legacyD,
				url: legacyD,
				host: 'legacy.example',
				filename: 'legacy.bin',
				status: 'downloaded',
				totalSize: 100,
				createdDate: '2026-12-01T00:00:00.000Z',
				updatedDate: '2026-12-01T00:01:00.000Z',
				completedDate: '2026-12-01T00:01:00.000Z',
				referrer: null,
				imported: false,
				importDate: null,
			})
			const beforeCount = (await DownloadHistory.query({})).total
			assert.deepEqual(await Task.createAdmitted({
				...TaskData.default(), url: legacyS, state: 'paused',
			}).then(omitReasons), { outcome: 'duplicate' })
			assert.equal((await DownloadHistory.query({})).total, beforeCount)

			// I2 & I6: restored task D paused blocks S on admission, isDuplicateUrl, and editTaskData; URL stays D
			const restoredD = 'https://restored.example/dl?click=1?click=1'
			const restoredS = 'https://restored.example/dl?click=1'
			const restored = await Task.create({
				...TaskData.default(), url: restoredD, state: 'paused', storageAPI: 'SegmentedFile',
			} as MultithreadedTaskData, 9200)
			assert.deepEqual(await Task.createAdmitted({
				...TaskData.default(), url: restoredS, state: 'paused',
			}).then(omitReasons), { outcome: 'duplicate' })
			assert.equal(await isDuplicateUrl({ url: restoredS }), true)
			assert.deepEqual(await backgroundRemote.editTaskData(other.id, { url: restoredS }).then(omitReasons), { outcome: 'duplicate' })
			assert.equal(restored.data.url, restoredD)

			// I5: failed-only history D admits S
			const failedD = 'https://failed-hist.example/dl?click=1?click=1'
			const failedS = 'https://failed-hist.example/dl?click=1'
			await DownloadHistory.addEntry({
				urlKey: failedD,
				url: failedD,
				host: 'failed-hist.example',
				filename: 'fail.bin',
				status: 'failed',
				totalSize: null,
				createdDate: '2026-12-01T00:00:00.000Z',
				updatedDate: '2026-12-01T00:01:00.000Z',
				completedDate: null,
				referrer: null,
				imported: false,
				importDate: null,
			})
			assert.equal((await Task.createAdmitted({
				...TaskData.default(), url: failedS, state: 'paused',
			})).outcome, 'created')

			// I4: create T while ON (stored raw T), switch OFF -> D false, T true, URL still T
			const tS = 'https://toggle.example/dl?click=1'
			const tD = `${tS}?click=1`
			const tT = `${tS}?click=1?click=1`
			const createdT = await Task.createAdmitted({
				...TaskData.default(), url: tT, state: 'paused',
			})
			assert.equal(createdT.outcome, 'created')
			if (createdT.outcome !== 'created') return
			const taskT = Task.get(createdT.taskId)!
			assert.equal(taskT.data.url, tT)
			await webextEnv.setStorage({ normalizeRepeatedQueryUrls: false })
			try {
				assert.equal(await isDuplicateUrl({ url: tD }), false)
				assert.equal(await isDuplicateUrl({ url: tT }), true)
				assert.equal(taskT.data.url, tT)
			} finally {
				await webextEnv.setStorage({ normalizeRepeatedQueryUrls: true })
			}
		} finally {
			console.warn = origWarn
		}
	})

	it('preserves repeated query suffixes for admission, history, and edits when normalization is off (R4, I3, I7)', async () => {
		await webextEnv.setStorage({ normalizeRepeatedQueryUrls: false })
		try {
			const single = 'https://example.com/dl/1?click=1'
			const repeated = `${single}?click=1?click=1`
			const created = await Task.createAdmitted({ ...TaskData.default(), url: repeated, state: 'paused' })
			assert.equal(created.outcome, 'created')
			if (created.outcome !== 'created') throw new Error('Task creation failed')
			const task = Task.get(created.taskId)!
			assert.equal(task.data.url, repeated)
			assert.equal(task.data.submittedUrl, repeated)
			assert.equal(await isDuplicateUrl({ url: repeated }), true)
			assert.equal(await isDuplicateUrl({ url: single }), false)
			await DownloadHistory.flushPendingWrites()
			const history = await backgroundRemote.queryDownloadHistory({})
			assert.ok(history)
			const rows = await backgroundRemote.getDownloadHistoryByIds(history.allIds)
			const matchingRow = rows?.find(row => row.url === repeated)
			assert.ok(matchingRow)
			assert.equal(matchingRow?.urlKey, repeated)
			assert.equal(matchingRow?.normalizedUrlKey, single)

			// I3: switching ON matches the record written while OFF
			await webextEnv.setStorage({ normalizeRepeatedQueryUrls: true })
			assert.equal(await isDuplicateUrl({ url: single }), true)
			await webextEnv.setStorage({ normalizeRepeatedQueryUrls: false })

			const edited = 'https://example.com/dl/2?submit=1?submit=1'
			assert.deepEqual(await backgroundRemote.editTaskData(task.id, { url: edited }), { outcome: 'updated' })
			assert.equal(task.data.url, edited)
			assert.equal(task.data.submittedUrl, edited)
		} finally {
			await webextEnv.setStorage({ normalizeRepeatedQueryUrls: true })
		}
	})
})
