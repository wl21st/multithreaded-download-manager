import crypto from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import fsPromises from 'node:fs/promises'
import path from 'node:path'
import {
	assertNoSymlinkEscape,
	isWithinRoot,
	resolveConfinedRelativePath,
	resolveDestinationTarget,
	validateDestination,
} from './paths.mjs'
import { openNativeFile, pickFolder, resolveSystemDownloads, revealNativeFile } from './platform.mjs'
import {
	ERROR_CODES,
	HostError,
	MAX_WRITE_CHUNK_BYTES,
	PROTOCOL_VERSION,
	mapOsError,
} from './protocol.mjs'

export const PARTIAL_DIR_NAME = '.mdm-partial'
export const META_SCHEMA_VERSION = 1
export const CHECKSUM_READ_CHUNK_BYTES = 1024 * 1024

export function coalesceRanges(ranges) {
	const clean = []
	for (const item of ranges) {
		if (!Array.isArray(item) || item.length !== 2) continue
		const [offset, length] = item
		if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length <= 0) {
			continue
		}
		clean.push([offset, length])
	}
	if (!clean.length) return []
	clean.sort((a, b) => a[0] - b[0] || a[1] - b[1])
	const merged = [[clean[0][0], clean[0][1]]]
	for (let i = 1; i < clean.length; i++) {
		const [start, len] = clean[i]
		const last = merged[merged.length - 1]
		const lastEnd = last[0] + last[1]
		if (start <= lastEnd) {
			const newEnd = Math.max(lastEnd, start + len)
			last[1] = newEnd - last[0]
		} else {
			merged.push([start, len])
		}
	}
	return merged
}

export function maxRangeEnd(ranges) {
	let maxEnd = 0
	for (const [offset, length] of ranges) {
		const end = offset + length
		if (end > maxEnd) maxEnd = end
	}
	return maxEnd
}

export function isContiguousCoverage(ranges, expectedTotalSize) {
	if (!Number.isSafeInteger(expectedTotalSize) || expectedTotalSize < 0) return false
	const merged = coalesceRanges(ranges)
	if (expectedTotalSize === 0) return merged.length === 0
	return merged.length === 1 && merged[0][0] === 0 && merged[0][1] === expectedTotalSize
}

const graphemeSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
	? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
	: null

function splitGraphemes(text) {
	if (graphemeSegmenter) {
		return Array.from(graphemeSegmenter.segment(text), s => s.segment)
	}
	return Array.from(text)
}

function addCollisionSuffix(filename, attempt, platform = process.platform) {
	if (attempt <= 0) return filename
	const dot = filename.lastIndexOf('.')
	const hasExt = dot > 0 && dot < filename.length - 1 && filename.length - dot <= 16
	const base = hasExt ? filename.slice(0, dot) : filename
	const ext = hasExt ? filename.slice(dot) : ''
	const suffix = `_${String(attempt).padStart(3, '0')}`
	const maxUnits = 255
	const graphemes = splitGraphemes(base)

	if (platform === 'win32') {
		let trimmedBase = graphemes.join('')
		while (trimmedBase.length + suffix.length + ext.length > maxUnits && graphemes.length > 0) {
			graphemes.pop()
			trimmedBase = graphemes.join('')
		}
		if (!trimmedBase && base) {
			const firstGrapheme = splitGraphemes(base)[0] || ''
			if (firstGrapheme.length + suffix.length + ext.length <= maxUnits) {
				trimmedBase = firstGrapheme
			}
		}
		return `${trimmedBase}${suffix}${ext}`
	}

	let trimmedBase = graphemes.join('')
	while (Buffer.byteLength(`${trimmedBase}${suffix}${ext}`, 'utf8') > maxUnits && graphemes.length > 0) {
		graphemes.pop()
		trimmedBase = graphemes.join('')
	}
	if (!trimmedBase && base) {
		const firstGrapheme = splitGraphemes(base)[0] || ''
		if (Buffer.byteLength(`${firstGrapheme}${suffix}${ext}`, 'utf8') <= maxUnits) {
			trimmedBase = firstGrapheme
		}
	}
	return `${trimmedBase}${suffix}${ext}`
}

async function fsyncDirectoryIfPosix(dirPath, platform = process.platform, required = false) {
	if (platform === 'win32') return
	let dh
	try {
		dh = await fsPromises.open(dirPath, fsConstants.O_RDONLY)
		await dh.sync()
	} catch (err) {
		if (required) {
			throw new HostError(ERROR_CODES.IO_ERROR, `Failed to sync publication directory: ${err.message}`, { osCode: err.code })
		}
		// Some filesystems do not support fsync on directories; best-effort on POSIX.
	} finally {
		if (dh) await dh.close().catch(() => {})
	}
}

async function writeFileAtomic(targetPath, content, platform = process.platform, durable = false) {
	const tmpPath = `${targetPath}.${process.pid}.tmp`
	let fh
	try {
		fh = await fsPromises.open(tmpPath, fsConstants.O_CREAT | fsConstants.O_WRONLY | fsConstants.O_TRUNC, 0o600)
		await fh.writeFile(content, 'utf8')
		await fh.sync()
		await fh.close()
		fh = null
		await fsPromises.rename(tmpPath, targetPath)
		await fsyncDirectoryIfPosix(path.dirname(targetPath), platform, durable)
	} catch (err) {
		if (fh) await fh.close().catch(() => {})
		await fsPromises.unlink(tmpPath).catch(() => {})
		throw err
	}
}

function validateMetaRecord(meta, expectedTaskUuid) {
	if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
		throw new HostError(ERROR_CODES.RECOVERY_MISMATCH, 'Checkpoint metadata is not a JSON object')
	}
	if (meta.schemaVersion !== META_SCHEMA_VERSION) {
		throw new HostError(
			ERROR_CODES.RECOVERY_MISMATCH,
			`Unsupported checkpoint schemaVersion: ${String(meta.schemaVersion)}`
		)
	}
	if (meta.taskUuid !== expectedTaskUuid) {
		throw new HostError(
			ERROR_CODES.RECOVERY_MISMATCH,
			`Checkpoint taskUuid mismatch (expected ${expectedTaskUuid}, got ${String(meta.taskUuid)})`
		)
	}
	if (!Array.isArray(meta.committedRanges)) {
		throw new HostError(ERROR_CODES.RECOVERY_MISMATCH, 'Checkpoint committedRanges is missing or invalid')
	}
	for (const entry of meta.committedRanges) {
		if (
			!Array.isArray(entry) ||
			entry.length !== 2 ||
			!Number.isSafeInteger(entry[0]) ||
			!Number.isSafeInteger(entry[1]) ||
			entry[0] < 0 ||
			entry[1] < 0
		) {
			throw new HostError(ERROR_CODES.RECOVERY_MISMATCH, 'Checkpoint committedRanges contains invalid range tuple')
		}
	}
	return coalesceRanges(meta.committedRanges)
}

async function ensurePartialDir(realRoot) {
	const partialDir = path.join(realRoot, PARTIAL_DIR_NAME)
	try {
		const st = await fsPromises.lstat(partialDir)
		if (st.isSymbolicLink()) {
			throw new HostError(ERROR_CODES.PATH_CONFINEMENT, 'Partial staging directory must not be a symlink')
		}
		if (!st.isDirectory()) {
			throw new HostError(ERROR_CODES.IO_ERROR, 'Partial staging path exists and is not a directory')
		}
	} catch (err) {
		if (err instanceof HostError) throw err
		if (err && err.code === 'ENOENT') {
			try {
				await fsPromises.mkdir(partialDir, { recursive: false })
			} catch (mkdirErr) {
				if (!mkdirErr || mkdirErr.code !== 'EEXIST') {
					throw mapOsError(mkdirErr, 'Failed to create partial staging directory')
				}
			}
		} else {
			throw mapOsError(err, 'Failed to inspect partial staging directory')
		}
	}
	return partialDir
}

async function ensureRegularNonSymlinkIfExists(filePath, label) {
	try {
		const st = await fsPromises.lstat(filePath)
		if (st.isSymbolicLink()) {
			throw new HostError(ERROR_CODES.PATH_CONFINEMENT, `${label} must not be a symbolic link`)
		}
		if (!st.isFile()) {
			throw new HostError(ERROR_CODES.RECOVERY_MISMATCH, `${label} is not a regular file`)
		}
		return st
	} catch (err) {
		if (err instanceof HostError) throw err
		if (err && err.code === 'ENOENT') return null
		throw mapOsError(err, `Failed to inspect ${label}`)
	}
}

export function createHostOperations(deps = {}) {
	const platform = deps.platform ?? process.platform
	const linkFile = deps.link ?? fsPromises.link
	const sessions = new Map()

	function serializeSession(session, fn) {
		const run = session.mutex.then(fn, fn)
		session.mutex = run.then(() => {}, () => {})
		return run
	}

	async function drainPendingWrites(session) {
		while (session.pendingWrites.size > 0) {
			await Promise.allSettled([...session.pendingWrites])
		}
	}

	async function openTask(params) {
		const { taskUuid, taskId, rootPath, isResume, expectedTotalSize } = params
		const existing = sessions.get(taskUuid)
		if (existing) {
			await abortTask({ taskUuid })
		}

		const dest = await validateDestination(rootPath, { platform })
		const partialDir = await ensurePartialDir(dest.realRoot)
		const partPath = path.join(partialDir, `${taskUuid}.part`)
		const metaPath = path.join(partialDir, `${taskUuid}.meta.json`)

		const partStat = await ensureRegularNonSymlinkIfExists(partPath, 'Partial file')
		const metaStat = await ensureRegularNonSymlinkIfExists(metaPath, 'Checkpoint file')
		if (partStat?.nlink > 1) {
			throw new HostError(ERROR_CODES.RECOVERY_MISMATCH, 'Partial file is already linked. Retry finalization to recover the published file.')
		}

		let committedRanges = []
		let totalSize = expectedTotalSize
		let handle
		let partialSize = 0

		if (isResume) {
			if (!partStat || !metaStat) {
				throw new HostError(
					ERROR_CODES.RECOVERY_MISMATCH,
					'Partial payload or checkpoint metadata is missing on disk; resume evidence preserved.'
				)
			}
			let parsedMeta
			try {
				const rawMeta = await fsPromises.readFile(metaPath, 'utf8')
				parsedMeta = JSON.parse(rawMeta)
			} catch (err) {
				throw new HostError(ERROR_CODES.RECOVERY_MISMATCH, `Checkpoint metadata is unreadable or corrupt: ${err.message}`)
			}
			committedRanges = validateMetaRecord(parsedMeta, taskUuid)
			if (
				parsedMeta.totalSize !== undefined &&
				parsedMeta.totalSize !== null &&
				expectedTotalSize !== undefined &&
				parsedMeta.totalSize !== expectedTotalSize
			) {
				throw new HostError(
					ERROR_CODES.RECOVERY_MISMATCH,
					`Checkpoint totalSize (${parsedMeta.totalSize}) does not match task totalSize (${expectedTotalSize})`
				)
			}
			if (totalSize === undefined && typeof parsedMeta.totalSize === 'number') {
				totalSize = parsedMeta.totalSize
			}
			const maxEnd = maxRangeEnd(committedRanges)
			if (partStat.size < maxEnd) {
				throw new HostError(
					ERROR_CODES.RECOVERY_MISMATCH,
					`Partial file size (${partStat.size}) is smaller than committed checkpoint end (${maxEnd})`
				)
			}
			if (totalSize !== undefined && partStat.size > totalSize) {
				throw new HostError(
					ERROR_CODES.RECOVERY_MISMATCH,
					`Partial file size (${partStat.size}) exceeds expected total size (${totalSize})`
				)
			}
			try {
				handle = await fsPromises.open(partPath, fsConstants.O_RDWR, 0o600)
			} catch (err) {
				throw mapOsError(err, 'Failed to open partial file for resume', { notFoundCode: ERROR_CODES.RECOVERY_MISMATCH })
			}
			partialSize = partStat.size
		} else {
			try {
				handle = await fsPromises.open(partPath, fsConstants.O_CREAT | fsConstants.O_RDWR | fsConstants.O_TRUNC, 0o600)
				const metaPayload = {
					schemaVersion: META_SCHEMA_VERSION,
					taskUuid,
					taskId: taskId ?? null,
					destinationRoot: dest.realRoot,
					totalSize: totalSize ?? null,
					committedRanges: [],
					partialSize: 0,
					updatedAt: new Date().toISOString(),
				}
				await writeFileAtomic(metaPath, JSON.stringify(metaPayload, null, 2) + '\n', platform)
			} catch (err) {
				if (handle) await handle.close().catch(() => {})
				throw mapOsError(err, 'Failed to initialize partial download file', {
					notFoundCode: ERROR_CODES.VOLUME_UNAVAILABLE,
				})
			}
		}

		const session = {
			taskUuid,
			taskId: taskId ?? null,
			rootPath: dest.rootPath,
			realRoot: dest.realRoot,
			deviceId: dest.deviceId,
			partialDir,
			partPath,
			metaPath,
			handle,
			totalSize,
			committedRanges,
			uncommittedRanges: [],
			pendingWrites: new Set(),
			mutex: Promise.resolve(),
			closed: false,
		}
		sessions.set(taskUuid, session)

		return {
			taskUuid,
			realRoot: dest.realRoot,
			deviceId: dest.deviceId,
			freeBytes: dest.freeBytes,
			partialPath: partPath,
			metaPath,
			committedRanges,
			partialSize,
			maxWriteChunkBytes: MAX_WRITE_CHUNK_BYTES,
		}
	}

	function getActiveSession(taskUuid) {
		const session = sessions.get(taskUuid)
		if (!session || session.closed || !session.handle) {
			throw new HostError(ERROR_CODES.VOLUME_UNAVAILABLE, `Task "${taskUuid}" does not have an open partial file handle`)
		}
		return session
	}

	async function writeChunk(params) {
		const { taskUuid, offset, dataBase64, dataBuffer } = params
		const session = getActiveSession(taskUuid)
		const buf = Buffer.isBuffer(dataBuffer) ? dataBuffer : Buffer.from(dataBase64, 'base64')
		if (buf.length > MAX_WRITE_CHUNK_BYTES) {
			throw new HostError(ERROR_CODES.INVALID_REQUEST, `Chunk size ${buf.length} exceeds ${MAX_WRITE_CHUNK_BYTES} bytes`)
		}
		if (buf.length === 0) {
			return { bytesWritten: 0 }
		}

		const writePromise = (async () => {
			if (session.closed || !session.handle) {
				throw new HostError(ERROR_CODES.VOLUME_UNAVAILABLE, `Task "${taskUuid}" handle closed before write`)
			}
			try {
				let totalWritten = 0
				while (totalWritten < buf.length) {
					const { bytesWritten } = await session.handle.write(
						buf,
						totalWritten,
						buf.length - totalWritten,
						offset + totalWritten
					)
					if (!bytesWritten) {
						throw new HostError(ERROR_CODES.IO_ERROR, 'Short write: 0 bytes written to partial file')
					}
					totalWritten += bytesWritten
				}
				session.uncommittedRanges.push([offset, totalWritten])
				return { bytesWritten: totalWritten }
			} catch (err) {
				throw mapOsError(err, 'Failed writing chunk to partial file', {
					notFoundCode: ERROR_CODES.VOLUME_UNAVAILABLE,
				})
			}
		})()

		session.pendingWrites.add(writePromise)
		try {
			return await writePromise
		} finally {
			session.pendingWrites.delete(writePromise)
		}
	}

	async function checkpoint(params) {
		const { taskUuid, totalSize } = params
		const session = getActiveSession(taskUuid)
		return serializeSession(session, async () => {
			if (session.closed || !session.handle) {
				throw new HostError(ERROR_CODES.VOLUME_UNAVAILABLE, `Task "${taskUuid}" handle closed before checkpoint`)
			}
			await drainPendingWrites(session)
			if (totalSize !== undefined && totalSize !== null) {
				session.totalSize = totalSize
			}
			const pendingSnapshot = session.uncommittedRanges.splice(0, session.uncommittedRanges.length)
			const nextCommitted = coalesceRanges([...session.committedRanges, ...pendingSnapshot])
			let st
			try {
				await session.handle.datasync()
				st = await session.handle.stat()
				const metaPayload = {
					schemaVersion: META_SCHEMA_VERSION,
					taskUuid: session.taskUuid,
					taskId: session.taskId,
					destinationRoot: session.realRoot,
					totalSize: session.totalSize ?? null,
					committedRanges: nextCommitted,
					partialSize: st.size,
					updatedAt: new Date().toISOString(),
				}
				await writeFileAtomic(session.metaPath, JSON.stringify(metaPayload, null, 2) + '\n', platform)
			} catch (err) {
				// Restore unsaved ranges if durability write failed so memory stays conservative.
				session.uncommittedRanges.unshift(...pendingSnapshot)
				throw mapOsError(err, 'Failed to persist checkpoint', {
					notFoundCode: ERROR_CODES.VOLUME_UNAVAILABLE,
				})
			}
			session.committedRanges = nextCommitted
			return {
				committedRanges: nextCommitted,
				partialSize: st.size,
			}
		})
	}

	async function verifyChecksum(params) {
		const { taskUuid, algorithm, expectedHex, expectedTotalSize } = params
		const session = getActiveSession(taskUuid)
		const cp = await checkpoint({ taskUuid, totalSize: expectedTotalSize })

		const st = await session.handle.stat().catch(err => {
			throw mapOsError(err, 'Failed to stat partial file for verification', {
				notFoundCode: ERROR_CODES.RECOVERY_MISMATCH,
			})
		})

		const checkSize = expectedTotalSize ?? st.size
		if (!isContiguousCoverage(cp.committedRanges, checkSize) || st.size !== checkSize) {
			throw new HostError(
				ERROR_CODES.RECOVERY_MISMATCH,
				`Incomplete coverage for checksum verification (partialSize=${st.size}, expected=${checkSize})`
			)
		}

		const hash = crypto.createHash(algorithm)
		const buffer = Buffer.allocUnsafe(CHECKSUM_READ_CHUNK_BYTES)
		let position = 0
		try {
			while (position < st.size) {
				const toRead = Math.min(CHECKSUM_READ_CHUNK_BYTES, st.size - position)
				const { bytesRead } = await session.handle.read(buffer, 0, toRead, position)
				if (bytesRead <= 0) break
				hash.update(buffer.subarray(0, bytesRead))
				position += bytesRead
			}
		} catch (err) {
			throw mapOsError(err, 'Failed reading partial file for checksum verification', {
				notFoundCode: ERROR_CODES.VOLUME_UNAVAILABLE,
			})
		}

		if (position !== st.size) {
			throw new HostError(ERROR_CODES.RECOVERY_MISMATCH, 'Unexpected EOF while reading partial file for checksum')
		}

		const hex = hash.digest('hex')
		if (expectedHex && hex.toLowerCase() !== expectedHex.toLowerCase()) {
			throw new HostError(
				ERROR_CODES.CHECKSUM_MISMATCH,
				`Checksum mismatch: expected ${expectedHex}, got ${hex}`
			)
		}
		return {
			algorithm,
			hex,
			verified: true,
		}
	}

	async function publishSameFsNonOverwriting(session, destDir, baseName, sourceStat) {
		const { partPath, realRoot, partialDir, taskUuid } = session
		const recordPath = path.join(partialDir, `${taskUuid}.publication.json`)
		await fsyncDirectoryIfPosix(realRoot, platform, true)
		for (let attempt = 0; attempt < 1000; attempt++) {
			const candidateName = addCollisionSuffix(baseName, attempt, platform)
			const candidatePath = path.join(destDir, candidateName)
			const record = {
				finalRelativePath: path.relative(realRoot, candidatePath).split(path.sep).join('/'),
				device: String(sourceStat.dev),
				inode: String(sourceStat.ino),
				size: Number(sourceStat.size),
			}
			// Record the candidate before creating its link so a lost reply can be retried safely.
			await writeFileAtomic(recordPath, JSON.stringify(record), platform, true)
			try {
				await linkFile(partPath, candidatePath)
				return candidatePath
			} catch (err) {
				if (!err) throw err
				if (err.code === 'EEXIST') continue
				if (err.code === 'EXDEV') {
					throw new HostError(
						ERROR_CODES.CROSS_DEVICE_FINALIZE,
						'Final destination is on a different filesystem from partial file'
					)
				}
				if (err.code === 'EPERM' || err.code === 'ENOTSUP' || err.code === 'ENOSYS' || err.code === 'EOPNOTSUPP') {
					throw new HostError(ERROR_CODES.IO_ERROR,
						'Destination cannot publish without replacing files because hard links are unavailable. The partial file is preserved.',
						{ osCode: err.code })
				}
				throw mapOsError(err, 'Failed to publish finalized file')
			}
		}
		throw new HostError(ERROR_CODES.CONFLICT, 'Could not find a collision-free filename after 1000 attempts')
	}

	async function finishPublication(taskUuid, partialDir, completedFilePath, finalRelativePath, size) {
		await fsyncDirectoryIfPosix(path.dirname(completedFilePath), platform, true)
		await fsPromises.unlink(path.join(partialDir, `${taskUuid}.part`)).catch(() => {})
		await fsPromises.unlink(path.join(partialDir, `${taskUuid}.meta.json`)).catch(() => {})
		await fsyncDirectoryIfPosix(partialDir, platform)
		return { completedFilePath, finalRelativePath, size }
	}

	async function recoverPublication(taskUuid, realRoot, partialDir, expectedTotalSize) {
		const recordPath = path.join(partialDir, `${taskUuid}.publication.json`)
		if (!await ensureRegularNonSymlinkIfExists(recordPath, 'Publication record')) return
		const record = JSON.parse(await fsPromises.readFile(recordPath, 'utf8'))
		if (record.size !== expectedTotalSize) return
		const { targetPath } = await resolveConfinedRelativePath(realRoot, record.finalRelativePath, { platform })
		const target = await fsPromises.lstat(targetPath, { bigint: true }).catch(err => {
			if (err.code === 'ENOENT') return null
			throw err
		})
		// An intent can outlive an EEXIST error. Only the original payload inode proves publication.
		if (!target?.isFile() || String(target.dev) !== record.device || String(target.ino) !== record.inode ||
			target.size !== BigInt(expectedTotalSize)) return
		return finishPublication(taskUuid, partialDir, targetPath, record.finalRelativePath, expectedTotalSize)
	}

	async function finalizeTask(params) {
		const { taskUuid, relativeTargetPath, expectedTotalSize, checksum, rootPath } = params
		const existing = sessions.get(taskUuid)
		if (existing || rootPath) {
			const realRoot = existing?.realRoot ?? (await validateDestination(rootPath, { platform })).realRoot
			const partialDir = existing?.partialDir ?? await ensurePartialDir(realRoot)
			const published = await recoverPublication(taskUuid, realRoot, partialDir, expectedTotalSize)
			if (published) {
				if (existing) await abortTask({ taskUuid })
				return published
			}
			if (!existing) {
				await openTask({ taskUuid, rootPath, isResume: true, expectedTotalSize })
				try { return await finalizeOpenTask(params) }
				catch (error) {
					await abortTask({ taskUuid }).catch(() => {})
					throw error
				}
			}
		}
		return finalizeOpenTask(params)
	}

	async function finalizeOpenTask({ taskUuid, relativeTargetPath, expectedTotalSize, checksum }) {
		const session = getActiveSession(taskUuid)

		const cp = await checkpoint({ taskUuid, totalSize: expectedTotalSize })
		const st = await session.handle.stat({ bigint: true }).catch(err => {
			throw mapOsError(err, 'Failed to stat partial file before finalization', {
				notFoundCode: ERROR_CODES.RECOVERY_MISMATCH,
			})
		})

		if (!isContiguousCoverage(cp.committedRanges, expectedTotalSize) || st.size !== BigInt(expectedTotalSize)) {
			throw new HostError(
				ERROR_CODES.RECOVERY_MISMATCH,
				`Incomplete coverage before finalization (partialSize=${st.size}, expected=${expectedTotalSize})`
			)
		}

		if (checksum) {
			const algorithm = checksum.length === 64 ? 'sha256' : 'sha1'
			await verifyChecksum({
				taskUuid,
				algorithm,
				expectedHex: checksum,
				expectedTotalSize,
			})
		}

		const confined = await resolveConfinedRelativePath(session.realRoot, relativeTargetPath, { platform })
		const subdirs = confined.segments.slice(0, -1)
		let currentDir = session.realRoot
		for (const dirSeg of subdirs) {
			currentDir = path.join(currentDir, dirSeg)
			try {
				const dirStat = await fsPromises.lstat(currentDir)
				if (dirStat.isSymbolicLink()) {
					const resolved = await fsPromises.realpath(currentDir)
					if (!isWithinRoot(session.realRoot, resolved, platform)) {
						throw new HostError(ERROR_CODES.PATH_CONFINEMENT, 'Target subdirectory symlink escapes destination root')
					}
					currentDir = resolved
				} else if (!dirStat.isDirectory()) {
					throw new HostError(ERROR_CODES.CONFLICT, `Target path component "${dirSeg}" exists and is not a directory`)
				}
			} catch (err) {
				if (err instanceof HostError) throw err
				if (err && err.code === 'ENOENT') {
					try {
						await fsPromises.mkdir(currentDir, { recursive: false })
						await fsyncDirectoryIfPosix(path.dirname(currentDir), platform, true)
					} catch (mkdirErr) {
						if (!mkdirErr || mkdirErr.code !== 'EEXIST') {
							throw mapOsError(mkdirErr, 'Failed to create target subdirectory')
						}
					}
				} else {
					throw mapOsError(err, 'Failed to prepare target subdirectory')
				}
			}
		}

		const targetParentReal = await fsPromises.realpath(currentDir).catch(err => {
			throw mapOsError(err, 'Target directory unavailable', { notFoundCode: ERROR_CODES.VOLUME_UNAVAILABLE })
		})
		if (!isWithinRoot(session.realRoot, targetParentReal, platform)) {
			throw new HostError(ERROR_CODES.PATH_CONFINEMENT, 'Target directory resolved outside destination root')
		}

		const parentStat = await fsPromises.stat(targetParentReal).catch(err => {
			throw mapOsError(err, 'Target directory unavailable', { notFoundCode: ERROR_CODES.VOLUME_UNAVAILABLE })
		})
		if (String(parentStat.dev) !== String(st.dev)) {
			throw new HostError(
				ERROR_CODES.CROSS_DEVICE_FINALIZE,
				'Target directory is on a different filesystem/device than partial file'
			)
		}

		const baseName = confined.segments[confined.segments.length - 1]

		return serializeSession(session, async () => {
			await drainPendingWrites(session)
			if (session.handle) {
				await session.handle.datasync().catch(() => {})
				await session.handle.close().catch(() => {})
				session.handle = null
			}

			let completedFilePath
			try {
				completedFilePath = await publishSameFsNonOverwriting(session, targetParentReal, baseName, st)
			} catch (err) {
				// Reopen partial handle if finalization failed so subsequent retry/edit remains functional.
				session.handle = await fsPromises.open(session.partPath, fsConstants.O_RDWR, 0o600).catch(() => null)
				throw err
			}

			session.closed = true
			sessions.delete(taskUuid)

			const finalRelativePath = path.relative(session.realRoot, completedFilePath).split(path.sep).join('/')
			return finishPublication(taskUuid, session.partialDir, completedFilePath, finalRelativePath, expectedTotalSize)
		})
	}

	async function abortTask(params) {
		const { taskUuid } = params
		const session = sessions.get(taskUuid)
		if (!session) return { aborted: true }
		await serializeSession(session, async () => {
			session.closed = true
			await drainPendingWrites(session)
			if (session.handle) {
				await session.handle.close().catch(() => {})
				session.handle = null
			}
		})
		sessions.delete(taskUuid)
		return { aborted: true }
	}

	async function cleanupTask(params) {
		const { taskUuid, rootPath } = params
		const session = sessions.get(taskUuid)
		let realRoot
		if (session) {
			realRoot = session.realRoot
			await abortTask({ taskUuid })
		} else if (rootPath) {
			try {
				const st = await fsPromises.lstat(rootPath)
				if (st.isDirectory() || st.isSymbolicLink()) {
					realRoot = await fsPromises.realpath(rootPath)
				}
			} catch {
				return { cleaned: false }
			}
		}

		if (!realRoot) return { cleaned: false }
		const partialDir = path.join(realRoot, PARTIAL_DIR_NAME)
		const targets = new Set([
			path.join(partialDir, `${taskUuid}.part`),
			path.join(partialDir, `${taskUuid}.meta.json`),
			path.join(partialDir, `${taskUuid}.publication.json`),
			path.join(partialDir, `${taskUuid}.meta.json.${process.pid}.tmp`),
		])
		const entries = await fsPromises.readdir(partialDir).catch(() => [])
		for (const name of entries) {
			if (name.endsWith('.tmp') && (name.startsWith(`${taskUuid}.meta.json.`) ||
				name.startsWith(`${taskUuid}.publication.json.`))) {
				targets.add(path.join(partialDir, name))
			}
		}
		for (const file of targets) {
			if (isWithinRoot(realRoot, file, platform)) {
				await fsPromises.unlink(file).catch(() => {})
			}
		}
		return { cleaned: true }
	}

	async function resolveValidatedTargetFile(filePath, rootPath, { requireRegularNoSymlink = false } = {}) {
		let realRoot
		if (rootPath) {
			realRoot = await fsPromises.realpath(rootPath).catch(err => {
				throw mapOsError(err, 'Destination root unavailable', { notFoundCode: ERROR_CODES.VOLUME_UNAVAILABLE })
			})
			await assertNoSymlinkEscape(realRoot, filePath, { platform, aliasRoot: rootPath })
		}

		let st
		try {
			st = await fsPromises.lstat(filePath)
		} catch (err) {
			throw mapOsError(err, `File "${filePath}" not found`, { notFoundCode: ERROR_CODES.FILE_NOT_FOUND })
		}

		if (requireRegularNoSymlink) {
			if (st.isSymbolicLink()) {
				throw new HostError(ERROR_CODES.PATH_CONFINEMENT, 'Refusing to delete symbolic link')
			}
			if (!st.isFile()) {
				throw new HostError(ERROR_CODES.CONFLICT, 'Target path is not a regular file')
			}
		} else if (st.isSymbolicLink()) {
			const resolved = await fsPromises.realpath(filePath).catch(err => {
				throw mapOsError(err, `File "${filePath}" not found`, { notFoundCode: ERROR_CODES.FILE_NOT_FOUND })
			})
			if (realRoot && !isWithinRoot(realRoot, resolved, platform)) {
				throw new HostError(ERROR_CODES.PATH_CONFINEMENT, 'Target file escapes destination root')
			}
		}
		return { realRoot, filePath }
	}

	async function openFile(params) {
		const { filePath, rootPath } = params
		await resolveValidatedTargetFile(filePath, rootPath)
		await openNativeFile(filePath, deps)
		return { opened: true }
	}

	async function revealFile(params) {
		const { filePath, rootPath } = params
		await resolveValidatedTargetFile(filePath, rootPath)
		await revealNativeFile(filePath, deps)
		return { revealed: true }
	}

	async function deleteFile(params) {
		const { filePath, rootPath } = params
		await resolveValidatedTargetFile(filePath, rootPath, { requireRegularNoSymlink: true })
		try {
			await fsPromises.unlink(filePath)
		} catch (err) {
			throw mapOsError(err, `Failed to delete file "${filePath}"`, { notFoundCode: ERROR_CODES.FILE_NOT_FOUND })
		}
		return { deleted: true }
	}

	async function closeAll() {
		for (const taskUuid of [...sessions.keys()]) {
			await abortTask({ taskUuid }).catch(() => {})
		}
	}

	async function dispatch(req) {
		const { command, params } = req
		switch (command) {
			case 'ping':
				return {
					protocolVersion: PROTOCOL_VERSION,
					platform,
					nodeVersion: process.version,
					pid: process.pid,
				}
			case 'resolveSystemDownloads':
				return await resolveSystemDownloads(deps)
			case 'pickFolder':
				return await pickFolder(params, deps)
			case 'validateDestination': {
				const { destinationMode, destinationPath = '', destinationSubfolder = '' } = params
				let baseRoot
				let source
				if (destinationMode === 'systemDownloads') {
					const sys = await resolveSystemDownloads(deps)
					baseRoot = sys.path
					source = sys.source
				} else {
					baseRoot = destinationPath
					source = 'explicit'
				}
				const resolvedTarget = resolveDestinationTarget({
					baseRoot,
					subfolder: destinationSubfolder,
					platform,
				})
				const validation = await validateDestination(resolvedTarget.rootPath, {
					platform,
					mustBeWithinRoot: resolvedTarget.mustBeWithinRoot,
				})
				return {
					...validation,
					mode: destinationMode,
					source,
					baseRoot: resolvedTarget.baseRoot,
					promotedFromSubfolder: resolvedTarget.promotedFromSubfolder,
				}
			}
			case 'openTask':
				return await openTask(params)
			case 'writeChunk':
				return await writeChunk(params)
			case 'checkpoint':
				return await checkpoint(params)
			case 'verifyChecksum':
				return await verifyChecksum(params)
			case 'finalizeTask':
				return await finalizeTask(params)
			case 'abortTask':
				return await abortTask(params)
			case 'cleanupTask':
				return await cleanupTask(params)
			case 'openFile':
				return await openFile(params)
			case 'revealFile':
				return await revealFile(params)
			case 'deleteFile':
				return await deleteFile(params)
			default:
				throw new HostError(ERROR_CODES.INVALID_REQUEST, `Unsupported command: ${command}`)
		}
	}

	return {
		dispatch,
		closeAll,
		openTask,
		writeChunk,
		checkpoint,
		verifyChecksum,
		finalizeTask,
		abortTask,
		cleanupTask,
		openFile,
		revealFile,
		deleteFile,
	}
}
