import { describe, it, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv, recorded } from '../helpers/webext-env.js'
import { Settings } from '../../src/common/settings.js'
import { isWebExtOOPDisabled } from '../../src/background/webext-oop.js'
import { buildActivateWindowUpdate, detectPanelMode } from '../../src/panel/panel-window.js'

const heightOffset = isWebExtOOPDisabled ? 1 : 0

describe('standalone panel window defaults and bounds persistence', () => {
	let openPopupWindow!: typeof import('../../src/background/open-window.js').openPopupWindow
	let localSettings!: typeof import('../../src/background/settings.js').localSettings

	before(async () => {
		const settingsMod = await import('../../src/background/settings.js')
		localSettings = settingsMod.localSettings
		await localSettings.initialization
		const openWinMod = await import('../../src/background/open-window.js')
		openPopupWindow = openWinMod.openPopupWindow
	})

	beforeEach(async () => {
		webextEnv.resetRecorded()
		await webextEnv.clearStorage()
		localStorage.clear()
		;(localSettings.data as any).windowSize = 'default'
		;(localSettings.data as any).windowPosition = 'parentCenter'
		;(localSettings.data as any).openWindowIncognito = false
		;(browser.windows as any).getLastFocused = async () => ({
			id: 100,
			left: 100,
			top: 50,
			width: 1200,
			height: 900,
			type: 'normal',
		})
	})

	it('defaults iconClickAction to window', () => {
		assert.equal(new Settings().iconClickAction, 'window')
	})

	it('opens /panel/panel.html at 640x480 by default when no saved extents exist', async () => {
		await openPopupWindow('moz-extension://test-extension-id/panel/panel.html')
		assert.equal(recorded.windowsCreateCalls.length, 1)
		const call = recorded.windowsCreateCalls[0]
		assert.equal(call.type, 'popup')
		assert.equal(call.width, 640)
		assert.equal(call.height, 480 + heightOffset)
		assert.equal(call.left, 380)
		assert.equal(call.top, 260)
	})

	it('restores saved /panel/panel.html extents even when global window settings are default/parentCenter', async () => {
		localStorage.setItem('windowExtents./panel/panel.html', JSON.stringify({
			left: 42,
			top: 77,
			width: 780,
			height: 520,
		}))

		await openPopupWindow('moz-extension://test-extension-id/panel/panel.html')
		assert.equal(recorded.windowsCreateCalls.length, 1)
		const call = recorded.windowsCreateCalls[0]
		assert.equal(call.width, 780)
		assert.equal(call.height, 520 + heightOffset)
		assert.equal(call.left, 42)
		assert.equal(call.top, 77)
	})

	it('clamps overly small saved /panel/panel.html dimensions to sane minimums', async () => {
		localStorage.setItem('windowExtents./panel/panel.html', JSON.stringify({
			left: 10,
			top: 20,
			width: 80,
			height: 60,
		}))

		await openPopupWindow('moz-extension://test-extension-id/panel/panel.html')
		const call = recorded.windowsCreateCalls[0]
		assert.equal(call.width, 240)
		assert.equal(call.height, 200 + heightOffset)
	})

	it('still respects global windowSize/windowPosition for non-panel dialogs', async () => {
		localStorage.setItem('windowExtents./dialog/edit.html', JSON.stringify({
			left: 15,
			top: 25,
			width: 900,
			height: 450,
		}))

		await openPopupWindow('moz-extension://test-extension-id/dialog/edit.html?id=1')
		const call = recorded.windowsCreateCalls[0]
		assert.equal(call.width, 700)
		assert.equal(call.height, 320 + heightOffset)
		assert.notEqual(call.left, 15)
		assert.notEqual(call.top, 25)
	})

	it('restores minimized windows with state normal without un-maximizing maximized windows', () => {
		assert.deepEqual(buildActivateWindowUpdate('minimized'), {
			focused: true,
			state: 'normal',
		})
		assert.deepEqual(buildActivateWindowUpdate('maximized'), { focused: true })
		assert.deepEqual(buildActivateWindowUpdate('normal'), { focused: true })
		assert.deepEqual(buildActivateWindowUpdate(undefined), { focused: true })
	})

	it('detects panel mode accurately across popup, standalone window, tab, and sidebar', () => {
		assert.equal(detectPanelMode('popup', true, false), 'window')
		assert.equal(detectPanelMode('popup', false, false), 'window')
		assert.equal(detectPanelMode('normal', true, false), 'tab')
		assert.equal(detectPanelMode('normal', false, true), 'popup')
		assert.equal(detectPanelMode('normal', false, false), 'sidebar')
	})
})
