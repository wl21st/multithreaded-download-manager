import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
	DestinationOptionsBridge,
	evaluateDestinationUIState,
	pickAndValidateDestinationFolder,
} from '../../src/options/destination-options.js'

describe('Options destination controller', () => {
	it('reports unavailable helper clearly without false valid state', async () => {
		const bridge: DestinationOptionsBridge = {
			async getHelperStatus() {
				return { available: false, code: 'HELPER_UNAVAILABLE', error: 'Not installed' }
			},
			async resolveDestinationPreview() {
				return { ok: false }
			},
			async validateDestinationConfig() {
				return { ok: false }
			},
			async pickDestinationFolder() {
				return { ok: false }
			},
		}

		const state = await evaluateDestinationUIState(
			{ destinationMode: 'systemDownloads', destinationPath: '', destinationSubfolder: '' },
			bridge
		)
		assert.equal(state.helperAvailable, false)
		assert.equal(state.valid, false)
		assert.equal(state.errorCode, 'HELPER_UNAVAILABLE')
	})

	it('resolves OS Downloads preview and promoted canonical absolute subfolder path', async () => {
		const bridge: DestinationOptionsBridge = {
			async getHelperStatus() {
				return { available: true, protocolVersion: 1, pid: 1234 }
			},
			async resolveDestinationPreview() {
				return { ok: true, path: '/Users/alice/Downloads', source: 'macos-home-downloads' }
			},
			async validateDestinationConfig(cfg) {
				return {
					ok: true,
					rootPath: '/Users/alice/External/下载',
					realRoot: '/Volumes/SSD/下载',
					promotedFromSubfolder: cfg.destinationSubfolder.includes('..'),
					freeBytes: 1024 * 1024 * 1024,
				}
			},
			async pickDestinationFolder() {
				return { ok: true, cancelled: false, path: '/Volumes/SSD/下载' }
			},
		}

		const state = await evaluateDestinationUIState(
			{ destinationMode: 'systemDownloads', destinationPath: '', destinationSubfolder: '../External/下载' },
			bridge
		)
		assert.equal(state.helperAvailable, true)
		assert.equal(state.valid, true)
		assert.equal(state.systemDownloadsPath, '/Users/alice/Downloads')
		assert.equal(state.promotedFromSubfolder, true)
		assert.equal(state.effectivePath, '/Volumes/SSD/下载')

		const picked = await pickAndValidateDestinationFolder('/Users/alice/Downloads', '', bridge)
		assert.equal(picked.picked, true)
		if (picked.picked) {
			assert.equal(picked.selectedPath, '/Volumes/SSD/下载')
			assert.equal(picked.valid, true)
		}
	})

	it('surfaces PICKER_UNAVAILABLE and read-only folder validation failures cleanly', async () => {
		const bridge: DestinationOptionsBridge = {
			async getHelperStatus() { return { available: true, protocolVersion: 1, pid: 1 } },
			async resolveDestinationPreview() { return { ok: true, path: '/home/u/Downloads' } },
			async validateDestinationConfig() {
				return { ok: false, code: 'PERMISSION_DENIED', error: 'Destination folder is not writable' }
			},
			async pickDestinationFolder() {
				return { ok: false, code: 'PICKER_UNAVAILABLE', error: 'No zenity/kdialog' }
			},
		}

		const pickFail = await pickAndValidateDestinationFolder('', '', bridge)
		assert.equal(pickFail.picked, false)
		assert.equal(pickFail.cancelled, false)
		assert.equal(pickFail.errorCode, 'PICKER_UNAVAILABLE')

		const roState = await evaluateDestinationUIState(
			{ destinationMode: 'explicitFolder', destinationPath: '/mnt/readonly', destinationSubfolder: '' },
			bridge
		)
		assert.equal(roState.valid, false)
		assert.equal(roState.errorCode, 'PERMISSION_DENIED')
	})
})
