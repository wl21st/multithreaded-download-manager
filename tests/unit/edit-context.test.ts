import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv } from '../helpers/webext-env.js'
import { loadEditFallbackContext } from '../../src/common/edit-context.js'
import { Settings } from '../../src/common/settings.js'

const KEYS = ['legacyFilenameDetectNonStandardURLEncoded', 'legacyFilenameEncoding'] as (keyof Settings)[]

describe('loadEditFallbackContext', () => {
	const runtime = webextEnv.browser.runtime
	const origSendMessage = runtime.sendMessage
	const origGetPlatformInfo = runtime.getPlatformInfo
	const origStorageGet = webextEnv.browser.storage.local.get
	let fallbackRequests = 0
	let fallbackAnswer: string | Error = 'Shift_JIS'

	function mockBackgroundFallback() {
		fallbackRequests = 0
		runtime.sendMessage = async (msg: any) => {
			if (msg?.remoteProxyId === 'BackgroundRemote' && msg?.name === 'getFallbackEncoding') {
				fallbackRequests++
				if (fallbackAnswer instanceof Error) throw fallbackAnswer
				return fallbackAnswer
			}
			return origSendMessage(msg)
		}
	}

	afterEach(async () => {
		runtime.sendMessage = origSendMessage
		runtime.getPlatformInfo = origGetPlatformInfo
		webextEnv.browser.storage.local.get = origStorageGet
		fallbackAnswer = 'Shift_JIS'
		await webextEnv.clearStorage()
		webextEnv.setPlatformOS('win')
	})

	it('loads settings and the platform without asking for a fallback encoding when legacy detection is off', async () => {
		webextEnv.setPlatformOS('mac')
		await webextEnv.setStorage({ legacyFilenameDetectNonStandardURLEncoded: false, legacyFilenameEncoding: '' })
		mockBackgroundFallback()

		const context = await loadEditFallbackContext(KEYS)

		assert.equal(context.os, 'mac')
		assert.equal(context.fallbackEncoding, 'UTF-8')
		assert.equal(context.settings.legacyFilenameDetectNonStandardURLEncoded, false)
		assert.equal(fallbackRequests, 0)
	})

	it('uses the background fallback encoding when non-standard detection has no explicit encoding', async () => {
		await webextEnv.setStorage({ legacyFilenameDetectNonStandardURLEncoded: true, legacyFilenameEncoding: '' })
		mockBackgroundFallback()

		const context = await loadEditFallbackContext(KEYS)

		assert.equal(context.fallbackEncoding, 'Shift_JIS')
		assert.equal(fallbackRequests, 1)
	})

	it('does not ask the background when an explicit legacy encoding is set', async () => {
		await webextEnv.setStorage({ legacyFilenameDetectNonStandardURLEncoded: true, legacyFilenameEncoding: 'GBK' })
		mockBackgroundFallback()

		const context = await loadEditFallbackContext(KEYS)

		assert.equal(context.fallbackEncoding, 'UTF-8')
		assert.equal(context.settings.legacyFilenameEncoding, 'GBK')
		assert.equal(fallbackRequests, 0)
	})

	it('falls back to UTF-8 when the background cannot report its fallback encoding', async () => {
		await webextEnv.setStorage({ legacyFilenameDetectNonStandardURLEncoded: true, legacyFilenameEncoding: '' })
		mockBackgroundFallback()
		fallbackAnswer = new Error('background unavailable')

		const context = await loadEditFallbackContext(KEYS)

		assert.equal(context.fallbackEncoding, 'UTF-8')
		assert.equal(fallbackRequests, 1)
	})

	it('uses default settings and the win platform when storage and platform lookups fail', async () => {
		webextEnv.browser.storage.local.get = async () => { throw new Error('storage unavailable') }
		runtime.getPlatformInfo = async () => { throw new Error('platform unavailable') }
		mockBackgroundFallback()

		const context = await loadEditFallbackContext(KEYS)

		assert.equal(context.os, 'win')
		assert.equal(context.settings.legacyFilenameDetectNonStandardURLEncoded, new Settings().legacyFilenameDetectNonStandardURLEncoded)
		assert.equal(context.fallbackEncoding, 'UTF-8')
		assert.equal(fallbackRequests, 0)
	})
})
