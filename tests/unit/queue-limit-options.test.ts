import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv } from '../helpers/webext-env.js'
import { remoteSettings } from '../../src/common/settings.js'
import { QueueLimitOptionsController } from '../../src/options/queue-limit-options.js'

function createRemoteController() {
	return new QueueLimitOptionsController({
		async load() {
			const data = await remoteSettings.load(['simultaneousTasks', 'hostDownloadLimits'])
			return {
				simultaneousTasks: data.simultaneousTasks,
				hostDownloadLimits: data.hostDownloadLimits,
			}
		},
		async save(patch) {
			await remoteSettings.set(patch)
		},
	})
}

describe('Options queue limit controller', () => {
	beforeEach(async () => {
		await webextEnv.setStorage({
			simultaneousTasks: '',
			hostDownloadLimits: [],
		})
	})

	it('resolves legacy blank simultaneousTasks to 10 on load and preserves valid saved values', async () => {
		const initial = createRemoteController()
		assert.deepEqual(await initial.load(), { globalLimit: 10, hostRules: [] })

		await webextEnv.setStorage({
			simultaneousTasks: 4,
			hostDownloadLimits: [{ host: 'FILES.example.com.', limit: 2 }],
		})
		const reloaded = createRemoteController()
		assert.deepEqual(await reloaded.load(), {
			globalLimit: 4,
			hostRules: [{ host: 'files.example.com', limit: 2 }],
		})
	})

	it('supports add, edit, remove, reload, and inline invalid-input rejection while keeping last valid config', async () => {
		const ctrl = createRemoteController()
		await ctrl.load()

		// Update global limit validly, then reject invalid global inputs
		const gOk = await ctrl.updateGlobalLimit('6')
		assert.equal(gOk.ok, true)
		assert.equal(ctrl.getState().globalLimit, 6)

		for (const badGlobal of ['0', '-2', '1.5', '', 'abc']) {
			const gBad = await ctrl.updateGlobalLimit(badGlobal)
			assert.deepEqual(gBad, { ok: false, reason: 'invalid-limit', field: 'global' })
			assert.equal(ctrl.getState().globalLimit, 6)
		}

		// Add valid rules (including IDN / case / trailing dot normalization)
		const add1 = await ctrl.addHostRule('FILES.Example.COM.', '2')
		assert.equal(add1.ok, true)
		const add2 = await ctrl.addHostRule('例え.jp', '3')
		assert.equal(add2.ok, true)
		assert.deepEqual(ctrl.getState().hostRules, [
			{ host: 'files.example.com', limit: 2 },
			{ host: 'xn--r8jz45g.jp', limit: 3 },
		])

		// Reject invalid hostname, invalid limit, and duplicate normalized hostname on add
		assert.deepEqual(await ctrl.addHostRule('https://files.example.com', '2'), {
			ok: false, reason: 'invalid-hostname', field: 'host',
		})
		assert.deepEqual(await ctrl.addHostRule('other.example.com', '0'), {
			ok: false, reason: 'invalid-limit', field: 'limit',
		})
		assert.deepEqual(await ctrl.addHostRule('files.example.com', '4'), {
			ok: false, reason: 'duplicate-hostname', field: 'host', host: 'files.example.com',
		})
		assert.deepEqual(await ctrl.addHostRule('XN--R8JZ45G.JP.', '4'), {
			ok: false, reason: 'duplicate-hostname', field: 'host', host: 'xn--r8jz45g.jp',
		})

		// Edit existing rule validly, then reject invalid edits
		const editOk = await ctrl.editHostRule('files.example.com', 'CDN.Files.Example.com', '5')
		assert.equal(editOk.ok, true)
		assert.deepEqual(ctrl.getState().hostRules, [
			{ host: 'cdn.files.example.com', limit: 5 },
			{ host: 'xn--r8jz45g.jp', limit: 3 },
		])
		assert.deepEqual(await ctrl.editHostRule('cdn.files.example.com', 'xn--r8jz45g.jp.', '5'), {
			ok: false, reason: 'duplicate-hostname', field: 'host', host: 'xn--r8jz45g.jp',
		})
		assert.deepEqual(await ctrl.editHostRule('cdn.files.example.com', 'cdn.files.example.com', '1.5'), {
			ok: false, reason: 'invalid-limit', field: 'limit',
		})
		assert.deepEqual(await ctrl.editHostRule('cdn.files.example.com', 'bad:8080', '5'), {
			ok: false, reason: 'invalid-hostname', field: 'host',
		})

		// Remove second rule
		const removeOk = await ctrl.removeHostRule('xn--r8jz45g.jp')
		assert.equal(removeOk.ok, true)
		assert.deepEqual(ctrl.getState().hostRules, [
			{ host: 'cdn.files.example.com', limit: 5 },
		])

		// Reloading from storage restores exact last valid state (none of the rejected edits persisted)
		const afterReload = createRemoteController()
		assert.deepEqual(await afterReload.load(), {
			globalLimit: 6,
			hostRules: [{ host: 'cdn.files.example.com', limit: 5 }],
		})
	})

	it('keeps the next rule when the same row is removed twice before its first save finishes', async () => {
		const remaining = { host: 'second.example', limit: 3 }
		let finishSave!: () => void
		const pendingSave = new Promise<void>(resolve => { finishSave = resolve })
		const saves: unknown[] = []
		const controller = new QueueLimitOptionsController({
			load: async () => ({
				simultaneousTasks: 4,
				hostDownloadLimits: [{ host: 'first.example', limit: 2 }, remaining],
			}),
			save: patch => {
				saves.push(patch.hostDownloadLimits)
				return pendingSave
			},
		})
		await controller.load()

		const removeRow = () => controller.removeHostRule('first.example')
		const firstClick = removeRow()
		const secondClick = removeRow()
		finishSave()
		await Promise.all([firstClick, secondClick])

		assert.deepEqual(controller.getState().hostRules, [remaining])
		assert.deepEqual(saves, [[remaining]])
	})
})
