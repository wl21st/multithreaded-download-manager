import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = fs.existsSync(path.resolve(__dirname, '../../native-host/host.mjs'))
	? path.resolve(__dirname, '../..')
	: path.resolve(__dirname, '../../..')

async function loadFsOps() {
	return await import(pathToFileURL(path.join(REPO_ROOT, 'native-host/lib/fs-ops.mjs')).href)
}
async function loadProtocol() {
	return await import(pathToFileURL(path.join(REPO_ROOT, 'native-host/lib/protocol.mjs')).href)
}

describe('native-host fs-ops integration', () => {
	const tempDirs: string[] = []
	function mkTmp(prefix = 'mdm-fs-') {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
		tempDirs.push(dir)
		return dir
	}

	afterEach(() => {
		while (tempDirs.length) {
			fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
		}
	})

	it('writes out-of-order chunks, checkpoints, verifies SHA-256, and finalizes Unicode paths collision-free', async () => {
		const { createHostOperations, PARTIAL_DIR_NAME } = await loadFsOps()
		const root = path.join(mkTmp(), '下载目标_📁')
		fs.mkdirSync(root)

		const ops = createHostOperations()
		const payload = Buffer.from('0123456789ABCDEF'.repeat(64), 'utf8') // 1024 bytes
		const sha256 = createHash('sha256').update(payload).digest('hex')

		try {
			const opened = await ops.openTask({
				taskUuid: 'task-unicode-1',
				taskId: 1,
				rootPath: root,
				isResume: false,
				expectedTotalSize: payload.length,
			})
			assert.ok(opened.partialPath.includes(PARTIAL_DIR_NAME))

			// Write second half before first half (out-of-order offset writes)
			await ops.writeChunk({
				taskUuid: 'task-unicode-1',
				offset: 512,
				dataBase64: payload.subarray(512).toString('base64'),
			})
			const cp1 = await ops.checkpoint({ taskUuid: 'task-unicode-1', totalSize: payload.length })
			assert.deepEqual(cp1.committedRanges, [[512, 512]])

			// Simulate pause/restart recovery
			await ops.abortTask({ taskUuid: 'task-unicode-1' })
			const resumed = await ops.openTask({
				taskUuid: 'task-unicode-1',
				taskId: 1,
				rootPath: root,
				isResume: true,
				expectedTotalSize: payload.length,
			})
			assert.deepEqual(resumed.committedRanges, [[512, 512]])

			// Fill first half
			await ops.writeChunk({
				taskUuid: 'task-unicode-1',
				offset: 0,
				dataBase64: payload.subarray(0, 512).toString('base64'),
			})

			// Pre-create colliding destination file so finalization picks collision-free name
			const targetSubdir = path.join(root, '子目录')
			fs.mkdirSync(targetSubdir)
			const existingPath = path.join(targetSubdir, '测试文件_🚀.bin')
			fs.writeFileSync(existingPath, 'existing-content', 'utf8')

			const finalized = await ops.finalizeTask({
				taskUuid: 'task-unicode-1',
				relativeTargetPath: '子目录/测试文件_🚀.bin',
				expectedTotalSize: payload.length,
				checksum: sha256,
			})

			assert.equal(path.basename(finalized.completedFilePath), '测试文件_🚀 (1).bin')
			assert.equal(fs.readFileSync(existingPath, 'utf8'), 'existing-content')
			assert.deepEqual(fs.readFileSync(finalized.completedFilePath), payload)
			assert.equal(fs.existsSync(opened.partialPath), false)
			assert.equal(fs.existsSync(opened.metaPath), false)
		} finally {
			await ops.closeAll()
		}
	})

	it('rejects incomplete coverage, checksum mismatches, and tampered checkpoints with evidence preserved', async () => {
		const { createHostOperations } = await loadFsOps()
		const { ERROR_CODES } = await loadProtocol()
		const root = mkTmp()
		const ops = createHostOperations()

		try {
			const opened = await ops.openTask({
				taskUuid: 'task-err-1',
				taskId: 2,
				rootPath: root,
				isResume: false,
				expectedTotalSize: 20,
			})
			await ops.writeChunk({
				taskUuid: 'task-err-1',
				offset: 10,
				dataBase64: Buffer.from('0123456789').toString('base64'),
			})

			// Gap [0..10) means stat.size === 20, yet coverage is incomplete -> RECOVERY_MISMATCH
			await assert.rejects(
				ops.finalizeTask({
					taskUuid: 'task-err-1',
					relativeTargetPath: 'incomplete.bin',
					expectedTotalSize: 20,
				}),
				(e: any) => e.code === ERROR_CODES.RECOVERY_MISMATCH
			)
			assert.equal(fs.existsSync(opened.partialPath), true)
			assert.equal(fs.existsSync(opened.metaPath), true)

			// Fill gap, then fail checksum -> CHECKSUM_MISMATCH, evidence retained
			await ops.writeChunk({
				taskUuid: 'task-err-1',
				offset: 0,
				dataBase64: Buffer.from('abcdefghij').toString('base64'),
			})
			await assert.rejects(
				ops.finalizeTask({
					taskUuid: 'task-err-1',
					relativeTargetPath: 'bad-hash.bin',
					expectedTotalSize: 20,
					checksum: '0'.repeat(64),
				}),
				(e: any) => e.code === ERROR_CODES.CHECKSUM_MISMATCH
			)
			assert.equal(fs.existsSync(opened.partialPath), true)
			assert.equal(fs.existsSync(opened.metaPath), true)

			// Truncate partial file to simulate external tampering -> RECOVERY_MISMATCH on resume
			await ops.abortTask({ taskUuid: 'task-err-1' })
			fs.writeFileSync(opened.partialPath, 'tiny', 'utf8')
			await assert.rejects(
				ops.openTask({
					taskUuid: 'task-err-1',
					taskId: 2,
					rootPath: root,
					isResume: true,
					expectedTotalSize: 20,
				}),
				(e: any) => e.code === ERROR_CODES.RECOVERY_MISMATCH
			)
			assert.equal(fs.existsSync(opened.metaPath), true)
		} finally {
			await ops.closeAll()
		}
	})

	it('invokes openFile, revealFile (with Linux pathToFileURL fallback), and confined deleteFile safely', async () => {
		const { createHostOperations } = await loadFsOps()
		const { ERROR_CODES } = await loadProtocol()
		const root = mkTmp()
		const outside = mkTmp('mdm-outside-del-')
		const outsideFile = path.join(outside, 'secret.txt')
		fs.writeFileSync(outsideFile, 'keep-me', 'utf8')

		const calls: Array<{ cmd: string; args: string[] }> = []
		const ops = createHostOperations({
			platform: 'linux',
			execFile: async (cmd: string, args: string[]) => {
				calls.push({ cmd, args })
				if (cmd === 'dbus-send') {
					throw new Error('no dbus session')
				}
				return { stdout: '', stderr: '' }
			},
		})

		try {
			const targetFile = path.join(root, '目录', '文档_📄.txt')
			fs.mkdirSync(path.dirname(targetFile), { recursive: true })
			fs.writeFileSync(targetFile, 'hello', 'utf8')

			await ops.openFile({ filePath: targetFile, rootPath: root })
			await ops.revealFile({ filePath: targetFile, rootPath: root })

			assert.equal(calls[0].cmd, 'xdg-open')
			assert.equal(calls[0].args[0], targetFile)
			assert.equal(calls[1].cmd, 'dbus-send')
			assert.ok(calls[1].args.some(a => a.includes(pathToFileURL(targetFile).href)))
			// Fallback to xdg-open parent dir when dbus-send fails
			assert.equal(calls[2].cmd, 'xdg-open')
			assert.equal(calls[2].args[0], path.dirname(targetFile))

			// Refuses deleting outside rootPath or symlink
			await assert.rejects(
				ops.deleteFile({ filePath: outsideFile, rootPath: root }),
				(e: any) => e.code === ERROR_CODES.PATH_CONFINEMENT
			)
			const symlinkPath = path.join(root, 'link.txt')
			fs.symlinkSync(outsideFile, symlinkPath)
			await assert.rejects(
				ops.deleteFile({ filePath: symlinkPath, rootPath: root }),
				(e: any) => e.code === ERROR_CODES.PATH_CONFINEMENT
			)

			// Confined regular file deletion succeeds
			const delRes = await ops.deleteFile({ filePath: targetFile, rootPath: root })
			assert.equal(delRes.deleted, true)
			assert.equal(fs.existsSync(targetFile), false)
			assert.equal(fs.existsSync(outsideFile), true)
		} finally {
			await ops.closeAll()
		}
	})
})
