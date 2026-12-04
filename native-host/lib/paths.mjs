import crypto from 'node:crypto'
import fs, { constants as fsConstants } from 'node:fs'
import fsPromises from 'node:fs/promises'
import path from 'node:path'
import { ERROR_CODES, HostError, assertValidString, mapOsError } from './protocol.mjs'

function pathApi(platform = process.platform) {
	return platform === 'win32' ? path.win32 : path.posix
}

export function isAbsolutePath(value, platform = process.platform) {
	if (typeof value !== 'string' || !value.length) return false
	if (platform === 'win32') {
		return /^(?:[a-zA-Z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/.test(value)
	}
	return value.startsWith('/')
}

export function hasParentTraversal(value) {
	return typeof value === 'string' && value.split(/[\\/]/).some(seg => seg === '..')
}

export function normalizeForCompare(p, platform = process.platform) {
	const api = pathApi(platform)
	let norm = api.normalize(p)
	const rootLen = api.parse(norm).root.length
	while (norm.length > rootLen && (norm.endsWith('/') || norm.endsWith('\\'))) {
		norm = norm.slice(0, -1)
	}
	if (platform === 'darwin' || platform === 'win32') {
		norm = norm.normalize('NFC').toLowerCase()
	}
	return norm
}

export function isWithinRoot(rootRealPath, candidatePath, platform = process.platform) {
	const api = pathApi(platform)
	const normRoot = normalizeForCompare(rootRealPath, platform)
	const normCand = normalizeForCompare(candidatePath, platform)
	if (normCand === normRoot) return true
	const sep = normRoot.endsWith(api.sep) ? '' : api.sep
	return normCand.startsWith(normRoot + sep)
}

export async function assertNoSymlinkEscape(realRoot, targetPath, opts = {}) {
	const platform = opts.platform ?? process.platform
	const lstat = opts.lstat ?? fsPromises.lstat
	const realpath = opts.realpath ?? fsPromises.realpath
	const aliasRoot = opts.aliasRoot
	const api = pathApi(platform)

	let effectiveTarget = targetPath
	if (!isWithinRoot(realRoot, effectiveTarget, platform)) {
		if (aliasRoot && isWithinRoot(aliasRoot, effectiveTarget, platform)) {
			const relFromAlias = api.relative(api.resolve(aliasRoot), api.resolve(effectiveTarget))
			effectiveTarget = api.join(realRoot, relFromAlias)
		} else {
			throw new HostError(ERROR_CODES.PATH_CONFINEMENT, 'Target path escapes destination root')
		}
	}

	const rel = api.relative(realRoot, effectiveTarget)
	if (!rel) return realRoot
	const segments = rel.split(/[\\/]/).filter(Boolean)
	if (segments.some(seg => seg === '..')) {
		throw new HostError(ERROR_CODES.PATH_CONFINEMENT, 'Parent traversal is not permitted')
	}

	let current = realRoot
	for (const seg of segments) {
		current = api.join(current, seg)
		let st
		try {
			st = await lstat(current)
		} catch (err) {
			if (err && err.code === 'ENOENT') {
				break
			}
			throw mapOsError(err, `Failed to inspect path "${current}"`, { notFoundCode: ERROR_CODES.VOLUME_UNAVAILABLE })
		}
		if (st.isSymbolicLink()) {
			const resolved = await realpath(current).catch(err => {
				throw mapOsError(err, `Failed to resolve symlink "${current}"`, { notFoundCode: ERROR_CODES.PATH_CONFINEMENT })
			})
			if (!isWithinRoot(realRoot, resolved, platform)) {
				throw new HostError(ERROR_CODES.PATH_CONFINEMENT, `Symlink "${current}" redirects outside destination root`)
			}
			current = resolved
		}
	}
	return current
}

export function resolveDestinationTarget({ baseRoot, subfolder = '', platform = process.platform }) {
	const api = pathApi(platform)
	assertValidString(baseRoot, 'baseRoot', { code: ERROR_CODES.FILENAME_INVALID })
	if (!isAbsolutePath(baseRoot, platform)) {
		throw new HostError(ERROR_CODES.FILENAME_INVALID, 'Base destination folder must be an absolute path')
	}
	const cleanBase = api.resolve(baseRoot)

	assertValidString(subfolder, 'destinationSubfolder', { allowEmpty: true, code: ERROR_CODES.FILENAME_INVALID })
	const trimmed = subfolder.trim()
	if (!trimmed) {
		return {
			rootPath: cleanBase,
			baseRoot: cleanBase,
			promotedFromSubfolder: false,
			mustBeWithinRoot: undefined,
		}
	}

	if (isAbsolutePath(trimmed, platform) || hasParentTraversal(trimmed)) {
		const promotedRoot = api.resolve(cleanBase, trimmed)
		return {
			rootPath: promotedRoot,
			baseRoot: cleanBase,
			promotedFromSubfolder: true,
			mustBeWithinRoot: undefined,
		}
	}

	const childRoot = api.resolve(cleanBase, trimmed)
	return {
		rootPath: childRoot,
		baseRoot: cleanBase,
		promotedFromSubfolder: false,
		mustBeWithinRoot: cleanBase,
	}
}

export async function validateDestination(rootPath, opts = {}) {
	const platform = opts.platform ?? process.platform
	const lstat = opts.lstat ?? fsPromises.lstat
	const stat = opts.stat ?? fsPromises.stat
	const realpath = opts.realpath ?? fsPromises.realpath
	const open = opts.open ?? fsPromises.open
	const unlink = opts.unlink ?? fsPromises.unlink
	const api = pathApi(platform)

	assertValidString(rootPath, 'destinationPath', { code: ERROR_CODES.FILENAME_INVALID })
	if (!isAbsolutePath(rootPath, platform)) {
		throw new HostError(ERROR_CODES.FILENAME_INVALID, 'Destination folder must be an absolute path')
	}
	const normalizedRoot = api.resolve(rootPath)

	if (opts.mustBeWithinRoot) {
		const realBase = await realpath(opts.mustBeWithinRoot).catch(err => {
			throw mapOsError(err, 'Base destination folder is unavailable', { notFoundCode: ERROR_CODES.VOLUME_UNAVAILABLE })
		})
		await assertNoSymlinkEscape(realBase, normalizedRoot, {
			platform,
			lstat,
			realpath,
			aliasRoot: opts.mustBeWithinRoot,
		})
	}

	// Never mkdir -p the configured root: it must already exist as a directory.
	let rootLstat
	try {
		rootLstat = await lstat(normalizedRoot)
	} catch (err) {
		throw mapOsError(err, `Destination folder "${normalizedRoot}" is unavailable`, {
			notFoundCode: ERROR_CODES.VOLUME_UNAVAILABLE,
		})
	}

	const realRoot = await realpath(normalizedRoot).catch(err => {
		throw mapOsError(err, `Destination folder "${normalizedRoot}" cannot be resolved`, {
			notFoundCode: ERROR_CODES.VOLUME_UNAVAILABLE,
		})
	})

	let rootStat
	try {
		rootStat = rootLstat.isSymbolicLink() ? await stat(realRoot) : rootLstat
	} catch (err) {
		throw mapOsError(err, `Destination folder "${normalizedRoot}" is unavailable`, {
			notFoundCode: ERROR_CODES.VOLUME_UNAVAILABLE,
		})
	}

	if (!rootStat.isDirectory()) {
		throw new HostError(ERROR_CODES.VOLUME_UNAVAILABLE, `Destination "${normalizedRoot}" is not a directory`)
	}

	const probeName = `.mdm-write-probe-${process.pid}-${crypto.randomUUID()}`
	const probePath = api.join(realRoot, probeName)
	let handle
	try {
		handle = await open(probePath, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600)
	} catch (err) {
		throw mapOsError(err, `Destination folder "${normalizedRoot}" is not writable`, {
			notFoundCode: ERROR_CODES.VOLUME_UNAVAILABLE,
		})
	} finally {
		if (handle) {
			await handle.close().catch(() => {})
			await unlink(probePath).catch(() => {})
		}
	}

	let freeBytes
	if (typeof fsPromises.statfs === 'function') {
		try {
			const sfs = await fsPromises.statfs(realRoot)
			freeBytes = Number(sfs.bavail) * Number(sfs.bsize)
		} catch {
			freeBytes = undefined
		}
	}

	return {
		valid: true,
		rootPath: normalizedRoot,
		realRoot,
		deviceId: String(rootStat.dev),
		...(freeBytes !== undefined && Number.isFinite(freeBytes) ? { freeBytes } : {}),
	}
}

const WIN_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[0-9\u00B9\u00B2\u00B3]|LPT[0-9\u00B9\u00B2\u00B3]|CONIN\$|CONOUT\$)(?:\.|$)/i

export async function resolveConfinedRelativePath(realRoot, relPath, opts = {}) {
	const platform = opts.platform ?? process.platform
	const api = pathApi(platform)
	assertValidString(relPath, 'relativePath', { code: ERROR_CODES.FILENAME_INVALID })

	if (isAbsolutePath(relPath, platform) || relPath.startsWith('/') || relPath.startsWith('\\')) {
		throw new HostError(ERROR_CODES.PATH_CONFINEMENT, 'Absolute filename overrides are not permitted')
	}

	const rawParts = relPath.split(/[\\/]/)
	if (rawParts.length === 0 || rawParts.some(p => p === '' || p === '.' || p === '..')) {
		throw new HostError(ERROR_CODES.PATH_CONFINEMENT, 'Filename contains empty, ".", or ".." path segments')
	}

	for (const part of rawParts) {
		if (platform === 'win32') {
			if (part.length > 255) {
				throw new HostError(ERROR_CODES.FILENAME_INVALID, `Path component exceeds 255 UTF-16 units`)
			}
			if (/[<>:"/\\|?*\x00-\x1F]/.test(part) || /[ .]$/.test(part) || WIN_RESERVED_RE.test(part)) {
				throw new HostError(ERROR_CODES.FILENAME_INVALID, `Invalid Windows filename component`)
			}
		} else {
			if (Buffer.byteLength(part, 'utf8') > 255) {
				throw new HostError(ERROR_CODES.FILENAME_INVALID, `Path component exceeds 255 UTF-8 bytes`)
			}
			if (/[\x00/]/.test(part)) {
				throw new HostError(ERROR_CODES.FILENAME_INVALID, `Invalid POSIX filename component`)
			}
		}
	}

	const targetPath = api.join(realRoot, ...rawParts)
	await assertNoSymlinkEscape(realRoot, targetPath, opts)
	return {
		segments: rawParts,
		targetPath,
		relativePath: rawParts.join('/'),
	}
}
