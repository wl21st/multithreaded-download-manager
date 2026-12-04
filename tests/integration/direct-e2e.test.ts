import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { webextEnv } from '../helpers/webext-env.js'
import { RangeServer, makeTestPayload } from '../helpers/range-server.js'
import { backgroundRemote } from '../../src/common/common.js'
import { TaskData, MultithreadedTaskData } from '../../src/common/task-data.js'
import { nativeHostClient } from '../../src/background/native-host-client.js'

webextEnv.enableWebRequestFetchBridge(true)

async function waitUntil(predicate: () => boolean, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs
	while (!predicate()) {
		if (Date.now() > deadline) {
			throw new Error('Timed out waiting for E2E condition')
		}
		await new Promise(r => setTimeout(r, 15))
	}
}

describe('End-to-end direct-to-disk download lifecycle (real native-host/host.mjs)', () => {
	const server = new RangeServer()
	const tempDirs: string[] = []
	let Task!: typeof import('../../src/background/task.js').Task

	function mkTmp(prefix = 'mdm-e2e-') {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
		tempDirs.push(dir)
		return dir
	}

	before(async () => {
		await server.start()
		await import('../../src/background/background.js')
		Task = (await import('../../src/background/task.js')).Task
		await Task.initialization
	})

	afterEach(async () => {
		for (const t of [...(Task as any).list]) {
			t.remove()
		}
		await new Promise(r => setTimeout(r, 25))
		nativeHostClient.disconnect()
		webextEnv.enableRealNativeHostBridge(false)
		await webextEnv.closeRealNativeHosts()
		server.clearRoutes()
		while (tempDirs.length) {
			fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
		}
	})

	after(async () => {
		await server.close()
		webextEnv.enableWebRequestFetchBridge(false)
	})

	it('executes multi-thread download, pause/reload recovery, SHA-256 verification, collision-free Unicode finalization, and native delete without IndexedDB staging', async () => {
		webextEnv.enableRealNativeHostBridge(true)
		const baseDir = mkTmp()
		const unicodeDest = path.join(baseDir, '目标目录_📦')
		fs.mkdirSync(unicodeDest)

		// Configure via explicitFolder + ..-promoted subfolder pointing to unicodeDest
		const dummySubBase = path.join(baseDir, 'sub')
		fs.mkdirSync(dummySubBase)
		await webextEnv.setStorage({
			destinationMode: 'explicitFolder',
			destinationPath: dummySubBase,
			destinationSubfolder: '../目标目录_📦',
		})

		const payload = makeTestPayload(768 * 1024) // 768 KiB across multiple 256 KiB frames
		const sha256 = createHash('sha256').update(payload).digest('hex')
		server.setRoute('/e2e.bin', {
			data: payload,
			acceptRanges: true,
			chunkSize: 32 * 1024,
			chunkDelayMs: 10,
		})

		// Pre-create colliding file to verify collision-free finalization preserves original
		const existingCollision = path.join(unicodeDest, '测试视频_🚀.bin')
		fs.writeFileSync(existingCollision, 'original-user-file', 'utf8')

		const task = await Task.create({
			...TaskData.default(),
			url: server.url('/e2e.bin'),
			filenameTemplate: '测试视频_🚀.bin',
			maxThreads: 4,
			minChunkSize: 64,
			maxRetries: 2,
			checksum: sha256,
		} as MultithreadedTaskData)

		// Let threads download part of the file, then pause and wait for durable checkpoint
		await waitUntil(() => task.data.totalSize === payload.length && task.data.destination !== undefined)
		await new Promise(r => setTimeout(r, 40))
		task.pause()
		assert.equal(task.data.state, 'paused')

		const metaFile = path.join(
			task.data.destination!.realRoot!,
			task.data.destination!.metaRelPath
		)
		await waitUntil(() => {
			if (!fs.existsSync(metaFile)) return false
			try {
				const meta = JSON.parse(fs.readFileSync(metaFile, 'utf-8'))
				return Array.isArray(meta.committedRanges) && meta.committedRanges.length > 0
			} catch {
				return false
			}
		})

		// Simulate browser restart: wait for pause flush/abort to settle, drop in-memory task, and disconnect host
		await (task as any).flushBeforeRemove.sync(() => { })
		const savedData = { ...task.data, creationDate: new Date(task.data.creationDate) }
		const savedId = task.id
		const idx = (Task as any).list.indexOf(task)
		if (idx >= 0) (Task as any).list.splice(idx, 1)
		nativeHostClient.disconnect()
		await new Promise(r => setTimeout(r, 30))

		server.setRoute('/e2e.bin', {
			data: payload,
			acceptRanges: true,
			chunkSize: 64 * 1024,
		})
		const reloaded = await Task.create(savedData, savedId)
		reloaded.start()

		await waitUntil(() => reloaded.data.state === 'completed')
		assert.ok(reloaded.data.completedFilePath)
		assert.equal(path.basename(reloaded.data.completedFilePath!), '测试视频_🚀 (1).bin')
		assert.equal(fs.readFileSync(existingCollision, 'utf8'), 'original-user-file')
		assert.deepEqual(new Uint8Array(fs.readFileSync(reloaded.data.completedFilePath!)), payload)

		const partFile = path.join(
			reloaded.data.destination!.realRoot!,
			reloaded.data.destination!.partialRelPath
		)
		assert.equal(fs.existsSync(partFile), false)
		assert.equal(fs.existsSync(metaFile), false)

		// Verify zero IndexedDB payload segments written
		const dbs = await indexedDB.databases()
		assert.equal(dbs.some(d => d.name === 'segments' || d.name === 'files'), false)

		// Explicit deleteTaskFile removes the completed file
		const delRes = await backgroundRemote.deleteTaskFile(reloaded.id)
		assert.equal(delRes.ok, true)
		assert.equal(fs.existsSync(reloaded.data.completedFilePath!), false)
	})
})
