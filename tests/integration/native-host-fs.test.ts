import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { link } from 'node:fs/promises'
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

	it('retains the checkpoint when the destination cannot publish without replacement', async () => {
		const { createHostOperations } = await loadFsOps()
		const rootPath = mkTmp()
		const file = path.join(rootPath, 'existing.bin')
		fs.writeFileSync(file, 'existing')
		const ops = createHostOperations({ link: async () => {
			throw Object.assign(new Error('hard links unavailable'), { code: 'ENOTSUP' })
		} })
		const taskUuid = 'task-no-hardlink'
		const opened = await ops.openTask({ taskUuid, rootPath, isResume: false, expectedTotalSize: 1 })
		try {
			await ops.writeChunk({ taskUuid, offset: 0, dataBase64: 'YQ==' })
			await assert.rejects(ops.finalizeTask({ taskUuid, relativeTargetPath: 'existing.bin', expectedTotalSize: 1 }),
				{ code: 'IO_ERROR' })
			assert.equal(fs.readFileSync(file, 'utf8'), 'existing')
			assert.equal(fs.readFileSync(opened.partialPath, 'utf8'), 'a')
			assert.ok(fs.existsSync(opened.metaPath))
			assert.equal(fs.existsSync(path.join(rootPath, 'existing_001.bin')), false)
		} finally { await ops.closeAll() }
	})

	it('recovers the collision-resolved filename after an interrupted publication', async () => {
		const { createHostOperations, PARTIAL_DIR_NAME } = await loadFsOps()
		const rootPath = mkTmp()
		const taskUuid = 'task-interrupted-publish'
		const params = { taskUuid, rootPath, relativeTargetPath: 'done.bin', expectedTotalSize: 1 }
		fs.writeFileSync(path.join(rootPath, 'done.bin'), 'existing')
		const interrupted = createHostOperations({ link: async (source: string, target: string) => {
			await link(source, target)
			throw Object.assign(new Error('interrupted after creating the final link'), { code: 'EIO' })
		} })
		const opened = await interrupted.openTask({ ...params, isResume: false })
		try {
			await interrupted.writeChunk({ taskUuid, offset: 0, dataBase64: 'YQ==' })
			await assert.rejects(interrupted.finalizeTask(params), { code: 'IO_ERROR' })
			assert.ok(fs.existsSync(opened.partialPath))
		} finally { await interrupted.closeAll() }

		const recovered = createHostOperations()
		try {
			const saved = await recovered.finalizeTask(params)
			assert.equal(saved.finalRelativePath, 'done_001.bin')
			assert.deepEqual(await recovered.finalizeTask(params), saved)
			assert.equal(fs.readFileSync(saved.completedFilePath, 'utf8'), 'a')
			assert.equal(fs.readFileSync(path.join(rootPath, 'done.bin'), 'utf8'), 'existing')
			assert.equal(fs.existsSync(path.join(rootPath, 'done_002.bin')), false)
			await recovered.cleanupTask({ taskUuid, rootPath })
			assert.equal(fs.existsSync(path.join(rootPath, PARTIAL_DIR_NAME, `${taskUuid}.publication.json`)), false)
			assert.ok(fs.existsSync(saved.completedFilePath))
		} finally { await recovered.closeAll() }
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

			assert.equal(path.basename(finalized.completedFilePath), '测试文件_🚀_001.bin')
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

	it('trims long Unicode filenames on grapheme boundaries during collision naming and removes stale .tmp artifacts in cleanupTask', async () => {
		const { createHostOperations, PARTIAL_DIR_NAME } = await loadFsOps()
		const root = mkTmp('mdm-grapheme-')
		const ops = createHostOperations()

		try {
			// Construct an existing 253-byte filename ending with a multi-codepoint ZWJ family emoji + '.bin'
			const existingName = 'a'.repeat(224) + '👨‍👩‍👧‍👦.bin' // 224 + 25 + 4 = 253 UTF-8 bytes
			fs.writeFileSync(path.join(root, existingName), 'existing', 'utf8')

			const opened = await ops.openTask({
				taskUuid: 'task-grapheme-1',
				taskId: 10,
				rootPath: root,
				isResume: false,
				expectedTotalSize: 5,
			})
			await ops.writeChunk({
				taskUuid: 'task-grapheme-1',
				offset: 0,
				dataBase64: Buffer.from('hello').toString('base64'),
			})
			const finalized = await ops.finalizeTask({
				taskUuid: 'task-grapheme-1',
				relativeTargetPath: existingName,
				expectedTotalSize: 5,
			})
			const outName = path.basename(finalized.completedFilePath)
			assert.ok(Buffer.byteLength(outName, 'utf8') <= 255)
			assert.notEqual(outName, existingName)
			assert.ok(outName.endsWith('_001.bin'))
			// Must NOT split the ZWJ family emoji leaving dangling ZWJ or partial scalar sequences before '_001.bin'
			const stem = outName.slice(0, -'_001.bin'.length)
			assert.equal(stem, 'a'.repeat(224))

			// Stale .meta.json.<oldPid>.tmp files cleaned by cleanupTask
			const partialDir = path.join(root, PARTIAL_DIR_NAME)
			fs.mkdirSync(partialDir, { recursive: true })
			const staleTmp = path.join(partialDir, 'task-stale-1.meta.json.999999.tmp')
			const staleMeta = path.join(partialDir, 'task-stale-1.meta.json')
			fs.writeFileSync(staleTmp, '{}', 'utf8')
			fs.writeFileSync(staleMeta, '{}', 'utf8')
			await ops.cleanupTask({ taskUuid: 'task-stale-1', rootPath: root })
			assert.equal(fs.existsSync(staleTmp), false)
			assert.equal(fs.existsSync(staleMeta), false)
			assert.equal(fs.existsSync(opened.partialPath), false)
		} finally {
			await ops.closeAll()
		}
	})

	it('uses unsuffixed names when available, numbers consecutive collisions, supports extensionless names, and preserves bytes', async () => {
		const { createHostOperations } = await loadFsOps()
		const rootPath = mkTmp('mdm-collision-sequence-')
		const ops = createHostOperations()
		const existing = new Map([
			['report.bin', 'keep-original'],
			['report_001.bin', 'keep-first-candidate'],
			['plain', 'keep-extensionless-original'],
		])
		for (const [name, content] of existing)
			fs.writeFileSync(path.join(rootPath, name), content, 'utf8')

		async function publish(taskUuid: string, filename: string, body: string) {
			const payload = Buffer.from(body)
			await ops.openTask({ taskUuid, rootPath, isResume: false, expectedTotalSize: payload.length })
			await ops.writeChunk({ taskUuid, offset: 0, dataBase64: payload.toString('base64') })
			return await ops.finalizeTask({ taskUuid, relativeTargetPath: filename, expectedTotalSize: payload.length })
		}

		try {
			const free = await publish('collision-free', 'free.txt', 'free')
			assert.equal(free.finalRelativePath, 'free.txt')
			const report = await publish('collision-report', 'report.bin', 'new-report')
			assert.equal(report.finalRelativePath, 'report_002.bin')
			const plain = await publish('collision-plain', 'plain', 'new-plain')
			assert.equal(plain.finalRelativePath, 'plain_001')
			for (const [name, content] of existing)
				assert.equal(fs.readFileSync(path.join(rootPath, name), 'utf8'), content)
			assert.equal(fs.readFileSync(report.completedFilePath, 'utf8'), 'new-report')
			assert.equal(fs.readFileSync(plain.completedFilePath, 'utf8'), 'new-plain')
		} finally { await ops.closeAll() }
	})

	it('reports conflict after exhausting _001 through _999 and retains the partial payload', async () => {
		const { createHostOperations } = await loadFsOps()
		const rootPath = mkTmp('mdm-collision-exhaustion-')
		for (let attempt = 0; attempt < 1000; attempt++) {
			const name = attempt === 0 ? 'full.bin' : `full_${String(attempt).padStart(3, '0')}.bin`
			fs.writeFileSync(path.join(rootPath, name), `existing-${attempt}`, 'utf8')
		}
		const ops = createHostOperations({
			link: async (source: string, target: string) => {
				if (fs.existsSync(target)) throw Object.assign(new Error('already exists'), { code: 'EEXIST' })
				await link(source, target)
			},
		})
		const taskUuid = 'collision-exhausted'
		try {
			const opened = await ops.openTask({ taskUuid, rootPath, isResume: false, expectedTotalSize: 4 })
			await ops.writeChunk({ taskUuid, offset: 0, dataBase64: Buffer.from('keep').toString('base64') })
			await assert.rejects(
				ops.finalizeTask({ taskUuid, relativeTargetPath: 'full.bin', expectedTotalSize: 4 }),
				{ code: 'CONFLICT' }
			)
			assert.equal(fs.readFileSync(opened.partialPath, 'utf8'), 'keep')
			assert.ok(fs.existsSync(opened.metaPath))
			assert.equal(fs.readFileSync(path.join(rootPath, 'full_999.bin'), 'utf8'), 'existing-999')
		} finally { await ops.closeAll() }
	})
})
