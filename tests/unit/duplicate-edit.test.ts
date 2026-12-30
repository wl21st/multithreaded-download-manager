import { describe, it, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv, recorded } from '../helpers/webext-env.js'
import { localSettings } from '../../src/background/settings.js'
import { Task } from '../../src/background/task.js'
import '../../src/background/multithreaded-task.js'
import { TaskData } from '../../src/common/task-data.js'
import { describeDuplicateReason } from '../../src/common/duplicate-report.js'
import { M } from '../../src/util/webext/i18n.js'

const pausedReason = { kind: 'task', state: 'paused' } as const

async function createPausedTask(url: string) {
	return Task.create({ ...TaskData.default(), url, state: 'paused' })
}

describe('duplicate URL edits (Task.editDataAdmitted)', () => {
	before(async () => {
		await localSettings.initialization
		await Task.initialization
	})

	beforeEach(() => {
		webextEnv.resetRecorded()
	})

	it('declining a duplicate edit changes nothing and sends one notice without URL text', async () => {
		const existingUrl = 'https://example.com/decline/existing.zip'
		const editingUrl = 'https://example.com/decline/editing.zip'
		const existing = await createPausedTask(existingUrl)
		const editing = await createPausedTask(editingUrl)

		const result = await editing.editDataAdmitted({ url: existingUrl })

		assert.deepEqual(result, { outcome: 'duplicate', reasons: [pausedReason, { kind: 'history', status: 'paused' }] })
		assert.equal(editing.data.url, editingUrl)
		assert.equal(editing.data.state, 'paused')
		assert.equal(existing.data.url, existingUrl)
		assert.equal(existing.data.state, 'paused')
		assert.equal(recorded.notificationsCreateCalls.length, 1)
		const message: string = recorded.notificationsCreateCalls[0].message
		assert.ok(message.includes(describeDuplicateReason(pausedReason)))
		assert.equal(message.includes(existingUrl), false)
	})

	it('applying a duplicate edit with an explicit override changes only that task', async () => {
		const existingUrl = 'https://example.com/apply/existing.zip'
		const editingUrl = 'https://example.com/apply/editing.zip'
		const existing = await createPausedTask(existingUrl)
		const editing = await createPausedTask(editingUrl)

		const result = await editing.editDataAdmitted({ url: existingUrl }, { overrideDuplicates: true })

		assert.deepEqual(result, { outcome: 'updated' })
		assert.equal(editing.data.url, existingUrl)
		assert.equal(existing.data.url, existingUrl)
		assert.equal(existing.data.state, 'paused')
		assert.equal(recorded.notificationsCreateCalls.length, 0)
	})

	it('reports a refusal unrelated to duplicates as a failure, not a duplicate', async () => {
		const url = 'https://example.com/refusal/task.zip'
		await createPausedTask(url)
		const task = await createPausedTask(url)
		Object.assign(task, { legacyMigrationInProgress: true })

		const result = await task.editDataAdmitted({ filenameTemplate: 'renamed.zip' })

		assert.deepEqual(result, { outcome: 'failed', error: M.e_unknownError })
		assert.equal(recorded.notificationsCreateCalls.length, 0)
	})
})
