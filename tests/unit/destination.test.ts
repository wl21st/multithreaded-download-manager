import { describe, it, before, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { webextEnv } from '../helpers/webext-env.js'
import { NativeHostClient, isNativeHostError } from '../../src/background/native-host-client.js'
import {
	createTaskDestinationSnapshot,
	resolveGlobalDestination,
	validateDestinationConfig,
	validateExistingTaskDestination,
} from '../../src/background/destination.js'
import { localSettings } from '../../src/background/settings.js'

describe('destination resolution & validation', () => {
	const tempDirs: string[] = []
	function mkTmp(prefix = 'mdm-dest-') {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
		tempDirs.push(dir)
		return dir
	}

	before(async () => {
		await localSettings.initialization
	})

	afterEach(async () => {
		webextEnv.enableRealNativeHostBridge(false)
		webextEnv.setConnectNativeHandler(undefined)
		await webextEnv.closeRealNativeHosts()
		await webextEnv.setStorage({
			destinationMode: 'systemDownloads',
			destinationPath: '',
			destinationSubfolder: '',
		})
		while (tempDirs.length) {
			fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
		}
	})

	it('validates explicit external folder, missing/unmounted root, and relative/absolute/.. subfolder promotion', async () => {
		webextEnv.enableRealNativeHostBridge(true)
		const client = new NativeHostClient()
		const baseDir = mkTmp('mdm-base-')
		const childDir = path.join(baseDir, 'sub-dir')
		const siblingDir = mkTmp('mdm-sibling-')
		fs.mkdirSync(childDir)

		try {
			// Empty explicit folder rejected client-side
			await assert.rejects(
				validateDestinationConfig({ destinationMode: 'explicitFolder', destinationPath: '   ' }, client),
				(e: any) => isNativeHostError(e, 'FILENAME_INVALID')
			)

			// Unmounted / missing explicit root fails without creating directory
			const missing = path.join(baseDir, 'unmounted-drive')
			await assert.rejects(
				validateDestinationConfig({ destinationMode: 'explicitFolder', destinationPath: missing }, client),
				(e: any) => isNativeHostError(e, 'VOLUME_UNAVAILABLE')
			)
			assert.equal(fs.existsSync(missing), false)

			// Relative subfolder without ..
			const relRes = await validateDestinationConfig(
				{ destinationMode: 'explicitFolder', destinationPath: baseDir, destinationSubfolder: 'sub-dir' },
				client
			)
			assert.equal(relRes.promotedFromSubfolder, false)
			assert.equal(relRes.realRoot, fs.realpathSync(childDir))

			// Subfolder containing .. promoted to canonical absolute root
			const relToSibling = path.relative(baseDir, siblingDir)
			const dotDotRes = await validateDestinationConfig(
				{ destinationMode: 'explicitFolder', destinationPath: baseDir, destinationSubfolder: relToSibling },
				client
			)
			assert.equal(dotDotRes.promotedFromSubfolder, true)
			assert.equal(dotDotRes.realRoot, fs.realpathSync(siblingDir))

			// Absolute subfolder promoted directly
			const absRes = await validateDestinationConfig(
				{ destinationMode: 'explicitFolder', destinationPath: baseDir, destinationSubfolder: siblingDir },
				client
			)
			assert.equal(absRes.promotedFromSubfolder, true)
			assert.equal(absRes.realRoot, fs.realpathSync(siblingDir))
		} finally {
			client.disconnect()
		}
	})

	it('keeps paused task destination isolated when global destination setting changes', async () => {
		webextEnv.enableRealNativeHostBridge(true)
		const client = new NativeHostClient()
		const driveA = mkTmp('mdm-drive-a-')
		const driveB = mkTmp('mdm-drive-b-')

		try {
			await webextEnv.setStorage({
				destinationMode: 'explicitFolder',
				destinationPath: driveA,
				destinationSubfolder: '',
			})
			const resA = await resolveGlobalDestination(client)
			const snapshotA = createTaskDestinationSnapshot(1, resA)
			assert.equal(snapshotA.realRoot, fs.realpathSync(driveA))

			// User changes global default to Drive B
			await webextEnv.setStorage({
				destinationMode: 'explicitFolder',
				destinationPath: driveB,
				destinationSubfolder: '',
			})
			const resB = await resolveGlobalDestination(client)
			assert.equal(resB.realRoot, fs.realpathSync(driveB))

			// Existing task snapshot still validates against Drive A
			const revalidatedA = await validateExistingTaskDestination(snapshotA, client)
			assert.equal(revalidatedA.realRoot, fs.realpathSync(driveA))
		} finally {
			client.disconnect()
		}
	})
})
