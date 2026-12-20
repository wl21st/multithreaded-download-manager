import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv } from '../helpers/webext-env.js'
import { Settings } from '../../src/common/settings.js'
import {
	applyConfirmationStorageChanges,
	createPanelConfirmationFlags,
	initPanelConfirmationFlags,
	shouldConfirmDeleteFile,
	shouldConfirmRemoveTask,
	shouldConfirmRemoveTasks,
} from '../../src/panel/panel-confirmations.js'

describe('panel confirmation bypass settings', () => {
	beforeEach(async () => {
		await webextEnv.clearStorage()
	})

	it('defaults skipConfirmDeleteFile and skipConfirmRemoveTask to false in Settings', () => {
		const defaults = new Settings()
		assert.equal(defaults.skipConfirmDeleteFile, false)
		assert.equal(defaults.skipConfirmRemoveTask, false)
	})

	it('prompts for deleteFile on completed tasks only when skipConfirmDeleteFile is false', () => {
		const defaultFlags = createPanelConfirmationFlags()
		assert.equal(shouldConfirmDeleteFile('completed', defaultFlags), true)
		assert.equal(shouldConfirmDeleteFile('failed', defaultFlags), false)

		const skipDeleteFlags = createPanelConfirmationFlags({ skipConfirmDeleteFile: true })
		assert.equal(shouldConfirmDeleteFile('completed', skipDeleteFlags), false)
		// FILE_NOT_FOUND fallback calls action_remove, which still respects skipConfirmRemoveTask
		assert.equal(shouldConfirmRemoveTask('failed', skipDeleteFlags), true)
		assert.equal(shouldConfirmRemoveTask('paused', skipDeleteFlags), true)
		assert.equal(shouldConfirmRemoveTask('completed', skipDeleteFlags), false)
	})

	it('controls single and bulk remove prompts independently via skipConfirmRemoveTask', () => {
		const defaultFlags = createPanelConfirmationFlags()
		assert.equal(shouldConfirmRemoveTask('downloading', defaultFlags), true)
		assert.equal(shouldConfirmRemoveTask('saving', defaultFlags), true)
		assert.equal(shouldConfirmRemoveTask('paused', defaultFlags), true)
		assert.equal(shouldConfirmRemoveTask('failed', defaultFlags), true)
		assert.equal(shouldConfirmRemoveTask('queued', defaultFlags), true)
		assert.equal(shouldConfirmRemoveTask('completed', defaultFlags), false)

		assert.equal(shouldConfirmRemoveTasks(['completed', 'failed'], defaultFlags), true)
		assert.equal(shouldConfirmRemoveTasks(['completed'], defaultFlags), false)

		const skipRemoveFlags = createPanelConfirmationFlags({ skipConfirmRemoveTask: true })
		assert.equal(shouldConfirmRemoveTask('downloading', skipRemoveFlags), false)
		assert.equal(shouldConfirmRemoveTask('failed', skipRemoveFlags), false)
		assert.equal(shouldConfirmRemoveTasks(['completed', 'failed'], skipRemoveFlags), false)
		// Does not disable deleteFile confirmation
		assert.equal(shouldConfirmDeleteFile('completed', skipRemoveFlags), true)
	})

	it('ignores non-local storage changes and applies live local storage changes', () => {
		const flags = createPanelConfirmationFlags()
		const changedSync = applyConfirmationStorageChanges(
			flags,
			{ skipConfirmDeleteFile: { newValue: true } },
			'sync'
		)
		assert.equal(changedSync, false)
		assert.equal(flags.skipConfirmDeleteFile, false)

		const changedLocal = applyConfirmationStorageChanges(
			flags,
			{
				skipConfirmDeleteFile: { newValue: true },
				skipConfirmRemoveTask: { newValue: true },
			},
			'local'
		)
		assert.equal(changedLocal, true)
		assert.equal(flags.skipConfirmDeleteFile, true)
		assert.equal(flags.skipConfirmRemoveTask, true)
	})

	it('loads initial flags from storage and reacts to browser.storage.onChanged', async () => {
		await browser.storage.local.set({
			skipConfirmDeleteFile: true,
			skipConfirmRemoveTask: false,
		})
		const { flags, ready } = initPanelConfirmationFlags()
		await ready
		assert.equal(flags.skipConfirmDeleteFile, true)
		assert.equal(flags.skipConfirmRemoveTask, false)

		await browser.storage.local.set({ skipConfirmRemoveTask: true })
		assert.equal(flags.skipConfirmRemoveTask, true)

		await browser.storage.local.set({ skipConfirmDeleteFile: false })
		assert.equal(flags.skipConfirmDeleteFile, false)
	})
})
