import { describe, it, before } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv } from '../helpers/webext-env.js'
import { DownloadHistory } from '../../src/background/download-history.js'

describe('Task.initialization history reconcile', () => {
	let Task!: typeof import('../../src/background/task.js').Task
	const errors: unknown[][] = []
	const warnings: unknown[][] = []
	const origError = console.error
	const origWarn = console.warn
	const origReconcile = DownloadHistory.reconcileOrphanedActiveEntries.bind(DownloadHistory)
	let reconcileCalls = 0

	before(async () => {
		await webextEnv.setStorage({
			removeCompletedTasksOnStart: false,
			removeFailedTasksOnStart: false,
		})
		console.error = (...args: unknown[]) => { errors.push(args) }
		console.warn = (...args: unknown[]) => { warnings.push(args) }
		DownloadHistory.reconcileOrphanedActiveEntries = async () => {
			reconcileCalls++
			throw new Error('reconcile boom')
		}
		try {
			Task = (await import('../../src/background/task.js')).Task
			await (await import('../../src/background/multithreaded-task.js')).MultithreadedTask.initialization
		} finally {
			DownloadHistory.reconcileOrphanedActiveEntries = origReconcile
			console.error = origError
			console.warn = origWarn
		}
	})

	it('logs and survives a reconcile failure without blocking initialization', async () => {
		assert.equal(reconcileCalls, 1)
		assert.ok(errors.some(args =>
			String(args[0]).includes('Failed to reconcile orphaned download history entries')))
		assert.equal(warnings.length, 0)
		const created = await Task.createAdmitted({
			...(await import('../../src/common/task-data.js')).TaskData.default(),
			url: 'https://reconcile-fail.example/a.bin', state: 'paused',
		})
		assert.equal(created.outcome, 'created')
	})
})
