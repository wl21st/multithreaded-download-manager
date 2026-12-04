import { describe, it, before, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { webextEnv, MockWebExtEvent, MockNativePort } from '../helpers/webext-env.js'
import { backgroundRemote } from '../../src/common/common.js'
import { TaskData, MultithreadedTaskData } from '../../src/common/task-data.js'
import { nativeHostClient, PROTOCOL_VERSION } from '../../src/background/native-host-client.js'

describe('Direct completed native file actions (BackgroundRemote)', () => {
	const tempDirs: string[] = []
	let Task!: typeof import('../../src/background/task.js').Task

	function mkTmp(prefix = 'mdm-actions-') {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
		tempDirs.push(dir)
		return dir
	}

	before(async () => {
		await import('../../src/background/background.js')
		Task = (await import('../../src/background/task.js')).Task
		await Task.initialization
	})

	afterEach(async () => {
		for (const t of [...(Task as any).list]) {
			t.remove()
		}
		nativeHostClient.disconnect()
		webextEnv.enableRealNativeHostBridge(false)
		webextEnv.setConnectNativeHandler(undefined)
		await webextEnv.closeRealNativeHosts()
		while (tempDirs.length) {
			fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
		}
	})

	it('routes openTaskFile, revealTaskFile, and confined deleteTaskFile without Firefox download IDs and preserves file on remove', async () => {
		const destDir = mkTmp()
		const fileA = path.join(destDir, '测试A.txt')
		const fileB = path.join(destDir, '保留B.txt')
		fs.writeFileSync(fileA, 'alpha', 'utf-8')
		fs.writeFileSync(fileB, 'beta', 'utf-8')

		const invoked: Array<{ command: string; params: any }> = []
		webextEnv.setConnectNativeHandler(() => {
			const onMessage = new MockWebExtEvent<(msg: any) => void>()
			const onDisconnect = new MockWebExtEvent<(port: MockNativePort) => void>()
			const port: MockNativePort = {
				name: 'multithreaded_download_manager_host',
				onMessage,
				onDisconnect,
				disconnect() {},
				postMessage(msg: any) {
					invoked.push({ command: msg.command, params: msg.params })
					if (msg.command === 'deleteFile') {
						fs.unlinkSync(msg.params.filePath)
					}
					queueMicrotask(() => {
						onMessage.dispatch({
							protocolVersion: PROTOCOL_VERSION,
							reqId: msg.reqId,
							ok: true,
							result: { opened: true, revealed: true, deleted: true },
						})
					})
				},
			}
			return port
		})

		const taskA = await Task.create({
			...TaskData.default(),
			url: 'https://example.com/a.txt',
			filenameTemplate: '测试A.txt',
			state: 'completed',
			storageAPI: 'DirectFile',
			completedFilePath: fileA,
			destination: {
				mode: 'explicitFolder',
				rootPath: destDir,
				realRoot: destDir,
				taskUuid: 'task-a-1',
				partialRelPath: '.mdm-partial/task-a-1.part',
				metaRelPath: '.mdm-partial/task-a-1.meta.json',
			},
		} as MultithreadedTaskData)

		const taskB = await Task.create({
			...TaskData.default(),
			url: 'https://example.com/b.txt',
			filenameTemplate: '保留B.txt',
			state: 'completed',
			storageAPI: 'DirectFile',
			completedFilePath: fileB,
			destination: {
				mode: 'explicitFolder',
				rootPath: destDir,
				realRoot: destDir,
				taskUuid: 'task-b-1',
				partialRelPath: '.mdm-partial/task-b-1.part',
				metaRelPath: '.mdm-partial/task-b-1.meta.json',
			},
		} as MultithreadedTaskData)

		assert.equal(taskA.data.fileAccessId, undefined)

		const openRes = await backgroundRemote.openTaskFile(taskA.id)
		assert.equal(openRes.ok, true)
		const revealRes = await backgroundRemote.revealTaskFile(taskA.id)
		assert.equal(revealRes.ok, true)

		assert.deepEqual(
			invoked.map(c => [c.command, c.params.filePath]),
			[
				['openFile', fileA],
				['revealFile', fileA],
			]
		)

		// Removing task B from list preserves its file on disk
		await backgroundRemote.callTaskMethod(taskB.id, 'remove')
		assert.equal(Task.get(taskB.id), undefined)
		assert.equal(fs.existsSync(fileB), true)

		// Explicit deleteTaskFile on task A deletes file and removes task
		const delRes = await backgroundRemote.deleteTaskFile(taskA.id)
		assert.equal(delRes.ok, true)
		assert.equal(fs.existsSync(fileA), false)
		assert.equal(Task.get(taskA.id), undefined)
	})
})
