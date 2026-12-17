export const PROTOCOL_VERSION = 1
export const HOST_NAME = 'multithreaded_download_manager_host'
export const ALLOWED_EXTENSION_ID = '{832f2e61-eeb8-427e-9d2c-fb2f31460026}'

export const MAX_WRITE_CHUNK_BYTES = 512 * 1024
export const MAX_MESSAGE_BYTES = 950 * 1024
export const MAX_PATH_COMPONENTS = 64

export const ERROR_CODES = Object.freeze({
	DISK_FULL: 'DISK_FULL',
	VOLUME_UNAVAILABLE: 'VOLUME_UNAVAILABLE',
	PERMISSION_DENIED: 'PERMISSION_DENIED',
	HELPER_UNAVAILABLE: 'HELPER_UNAVAILABLE',
	HELPER_DISCONNECTED: 'HELPER_DISCONNECTED',
	PROTOCOL_MISMATCH: 'PROTOCOL_MISMATCH',
	PATH_CONFINEMENT: 'PATH_CONFINEMENT',
	CROSS_DEVICE_FINALIZE: 'CROSS_DEVICE_FINALIZE',
	FILENAME_INVALID: 'FILENAME_INVALID',
	CONFLICT: 'CONFLICT',
	RECOVERY_MISMATCH: 'RECOVERY_MISMATCH',
	CHECKSUM_MISMATCH: 'CHECKSUM_MISMATCH',
	FILE_NOT_FOUND: 'FILE_NOT_FOUND',
	PICKER_UNAVAILABLE: 'PICKER_UNAVAILABLE',
	INVALID_REQUEST: 'INVALID_REQUEST',
	IO_ERROR: 'IO_ERROR',
})

export const ALLOWED_COMMANDS = new Set([
	'ping',
	'resolveSystemDownloads',
	'pickFolder',
	'validateDestination',
	'openTask',
	'writeChunk',
	'checkpoint',
	'verifyChecksum',
	'finalizeTask',
	'abortTask',
	'cleanupTask',
	'openFile',
	'revealFile',
	'deleteFile',
])

export class HostError extends Error {
	constructor(code, message, details = undefined) {
		super(message)
		this.name = 'HostError'
		this.code = code
		this.details = details
	}

	toJSON() {
		return {
			code: this.code,
			message: this.message,
			...(this.details !== undefined ? { details: this.details } : {}),
		}
	}
}

export function hasInvalidUnicodeOrNul(value) {
	if (typeof value !== 'string') return true
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i)
		if (code === 0) return true
		if (code >= 0xD800 && code <= 0xDBFF) {
			if (i + 1 >= value.length) return true
			const next = value.charCodeAt(i + 1)
			if (next < 0xDC00 || next > 0xDFFF) return true
			i++
		} else if (code >= 0xDC00 && code <= 0xDFFF) {
			return true
		}
	}
	return false
}

export function assertValidString(value, label, { allowEmpty = false, code = ERROR_CODES.INVALID_REQUEST } = {}) {
	if (typeof value !== 'string') {
		throw new HostError(code, `${label} must be a string`)
	}
	if (!allowEmpty && value.length === 0) {
		throw new HostError(code, `${label} must not be empty`)
	}
	if (hasInvalidUnicodeOrNul(value)) {
		throw new HostError(
			code === ERROR_CODES.INVALID_REQUEST ? ERROR_CODES.FILENAME_INVALID : code,
			`${label} contains NUL bytes or lone UTF-16 surrogates`
		)
	}
	return value
}

export function mapOsError(err, contextMessage = 'Filesystem operation failed', { notFoundCode = ERROR_CODES.FILE_NOT_FOUND } = {}) {
	if (err instanceof HostError) return err
	const osCode = err && typeof err === 'object' ? err.code : undefined
	const message = err && err.message ? `${contextMessage}: ${err.message}` : contextMessage
	switch (osCode) {
		case 'ENOSPC':
		case 'EDQUOT':
			return new HostError(ERROR_CODES.DISK_FULL, message, { osCode })
		case 'EACCES':
		case 'EPERM':
		case 'EROFS':
			return new HostError(ERROR_CODES.PERMISSION_DENIED, message, { osCode })
		case 'EXDEV':
			return new HostError(ERROR_CODES.CROSS_DEVICE_FINALIZE, message, { osCode })
		case 'EEXIST':
			return new HostError(ERROR_CODES.CONFLICT, message, { osCode })
		case 'ENXIO':
		case 'ENODEV':
		case 'ENOTDIR':
		case 'ESHUTDOWN':
			return new HostError(ERROR_CODES.VOLUME_UNAVAILABLE, message, { osCode })
		case 'ENOENT':
			return new HostError(notFoundCode, message, { osCode })
		case 'ENAMETOOLONG':
		case 'EINVAL':
			return new HostError(ERROR_CODES.FILENAME_INVALID, message, { osCode })
		default:
			return new HostError(ERROR_CODES.IO_ERROR, message, osCode ? { osCode } : undefined)
	}
}

export function encodeFrame(payload) {
	const json = JSON.stringify(payload)
	const byteLength = Buffer.byteLength(json, 'utf8')
	if (byteLength === 0 || byteLength > MAX_MESSAGE_BYTES) {
		throw new HostError(
			ERROR_CODES.INVALID_REQUEST,
			`Encoded message size ${byteLength} exceeds Native Messaging limit (${MAX_MESSAGE_BYTES} bytes)`
		)
	}
	const frame = Buffer.allocUnsafe(4 + byteLength)
	frame.writeUInt32LE(byteLength, 0)
	frame.write(json, 4, byteLength, 'utf8')
	return frame
}

export class FrameDecoder {
	constructor(maxMessageBytes = MAX_MESSAGE_BYTES) {
		this.maxMessageBytes = maxMessageBytes
		this.chunks = []
		this.head = 0
		this.totalBytes = 0
	}

	readHeaderLength() {
		const first = this.chunks[this.head]
		if (first.length >= 4) {
			return first.readUInt32LE(0)
		}
		const hdr = Buffer.allocUnsafe(4)
		let filled = 0
		for (let i = this.head; i < this.chunks.length && filled < 4; i++) {
			const c = this.chunks[i]
			const take = Math.min(4 - filled, c.length)
			c.copy(hdr, filled, 0, take)
			filled += take
		}
		return hdr.readUInt32LE(0)
	}

	consumePayload(msgLength) {
		const frameBytes = 4 + msgLength
		const first = this.chunks[this.head]
		if (first.length >= frameBytes) {
			const payloadBuf = first.subarray(4, frameBytes)
			if (first.length === frameBytes) {
				this.head++
			} else {
				this.chunks[this.head] = first.subarray(frameBytes)
			}
			this.totalBytes -= frameBytes
			return payloadBuf
		}

		// Skip 4-byte header across chunks
		let skip = 4
		while (skip > 0) {
			const head = this.chunks[this.head]
			if (head.length <= skip) {
				skip -= head.length
				this.head++
			} else {
				this.chunks[this.head] = head.subarray(skip)
				skip = 0
			}
		}

		const payloadBuf = Buffer.allocUnsafe(msgLength)
		let offset = 0
		while (offset < msgLength) {
			const head = this.chunks[this.head]
			const need = msgLength - offset
			if (head.length <= need) {
				head.copy(payloadBuf, offset)
				offset += head.length
				this.head++
			} else {
				head.copy(payloadBuf, offset, 0, need)
				this.chunks[this.head] = head.subarray(need)
				offset += need
			}
		}
		this.totalBytes -= frameBytes
		return payloadBuf
	}

	push(chunk) {
		if (!chunk || !chunk.length) return []
		const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
		this.chunks.push(buf)
		this.totalBytes += buf.length
		const messages = []

		try {
			while (this.totalBytes >= 4) {
				const msgLength = this.readHeaderLength()
				if (msgLength === 0 || msgLength > this.maxMessageBytes) {
					this.head = this.chunks.length
					this.totalBytes = 0
					throw new HostError(
						ERROR_CODES.INVALID_REQUEST,
						`Invalid frame length ${msgLength} (max ${this.maxMessageBytes})`
					)
				}
				if (this.totalBytes < 4 + msgLength) break
				const payloadBuf = this.consumePayload(msgLength)
				try {
					messages.push(JSON.parse(payloadBuf.toString('utf8')))
				} catch (err) {
					throw new HostError(ERROR_CODES.INVALID_REQUEST, `Malformed JSON frame: ${err.message}`)
				}
			}
		} finally {
			if (this.head === this.chunks.length) this.chunks.length = 0
			else if (this.head) this.chunks = this.chunks.slice(this.head)
			this.head = 0
		}
		return messages
	}
}

function assertNonNegativeSafeInt(value, label) {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
		throw new HostError(ERROR_CODES.INVALID_REQUEST, `${label} must be a non-negative safe integer`)
	}
	return value
}

function assertOptionalSafeInt(value, label) {
	if (value === undefined || value === null) return undefined
	return assertNonNegativeSafeInt(value, label)
}

function assertTaskUuid(value) {
	assertValidString(value, 'taskUuid')
	if (!/^[a-zA-Z0-9_-]{4,128}$/.test(value)) {
		throw new HostError(ERROR_CODES.INVALID_REQUEST, 'Invalid taskUuid format')
	}
	return value
}

export function validateRequest(msg) {
	if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
		throw new HostError(ERROR_CODES.INVALID_REQUEST, 'Request must be a JSON object')
	}
	if (msg.protocolVersion !== PROTOCOL_VERSION) {
		throw new HostError(
			ERROR_CODES.PROTOCOL_MISMATCH,
			`Unsupported protocolVersion: ${String(msg.protocolVersion)} (expected ${PROTOCOL_VERSION})`
		)
	}
	const { reqId, command } = msg
	if (!(typeof reqId === 'string' && reqId.length > 0) && !(typeof reqId === 'number' && Number.isSafeInteger(reqId))) {
		throw new HostError(ERROR_CODES.INVALID_REQUEST, 'reqId must be a non-empty string or safe integer')
	}
	if (typeof command !== 'string' || !ALLOWED_COMMANDS.has(command)) {
		throw new HostError(ERROR_CODES.INVALID_REQUEST, `Unsupported command: ${String(command)}`)
	}

	const params = msg.params === undefined ? {} : msg.params
	if (!params || typeof params !== 'object' || Array.isArray(params)) {
		throw new HostError(ERROR_CODES.INVALID_REQUEST, 'params must be an object')
	}

	switch (command) {
		case 'ping':
		case 'resolveSystemDownloads':
			break
		case 'pickFolder':
			if (params.initialPath !== undefined) {
				assertValidString(params.initialPath, 'params.initialPath', { allowEmpty: true, code: ERROR_CODES.FILENAME_INVALID })
			}
			break
		case 'validateDestination':
			assertValidString(params.destinationMode, 'params.destinationMode')
			if (params.destinationMode !== 'systemDownloads' && params.destinationMode !== 'explicitFolder') {
				throw new HostError(ERROR_CODES.INVALID_REQUEST, 'params.destinationMode must be systemDownloads or explicitFolder')
			}
			if (params.destinationPath !== undefined) {
				assertValidString(params.destinationPath, 'params.destinationPath', { allowEmpty: true, code: ERROR_CODES.FILENAME_INVALID })
			}
			if (params.destinationSubfolder !== undefined) {
				assertValidString(params.destinationSubfolder, 'params.destinationSubfolder', { allowEmpty: true, code: ERROR_CODES.FILENAME_INVALID })
			}
			break
		case 'openTask':
			assertTaskUuid(params.taskUuid)
			assertValidString(params.rootPath, 'params.rootPath', { code: ERROR_CODES.FILENAME_INVALID })
			if (typeof params.isResume !== 'boolean') {
				throw new HostError(ERROR_CODES.INVALID_REQUEST, 'params.isResume must be a boolean')
			}
			assertOptionalSafeInt(params.taskId, 'params.taskId')
			assertOptionalSafeInt(params.expectedTotalSize, 'params.expectedTotalSize')
			break
		case 'writeChunk': {
			assertTaskUuid(params.taskUuid)
			assertNonNegativeSafeInt(params.offset, 'params.offset')
			if (typeof params.dataBase64 !== 'string') {
				throw new HostError(ERROR_CODES.INVALID_REQUEST, 'params.dataBase64 must be a string')
			}
			const raw = Buffer.from(params.dataBase64, 'base64')
			if (raw.length > MAX_WRITE_CHUNK_BYTES) {
				throw new HostError(
					ERROR_CODES.INVALID_REQUEST,
					`Chunk size ${raw.length} exceeds limit of ${MAX_WRITE_CHUNK_BYTES} bytes`
				)
			}
			params.dataBuffer = raw
			break
		}
		case 'checkpoint':
			assertTaskUuid(params.taskUuid)
			assertOptionalSafeInt(params.totalSize, 'params.totalSize')
			break
		case 'verifyChecksum':
			assertTaskUuid(params.taskUuid)
			if (params.algorithm !== 'sha1' && params.algorithm !== 'sha256') {
				throw new HostError(ERROR_CODES.INVALID_REQUEST, 'params.algorithm must be sha1 or sha256')
			}
			if (params.expectedHex !== undefined) {
				assertValidString(params.expectedHex, 'params.expectedHex')
			}
			assertOptionalSafeInt(params.expectedTotalSize, 'params.expectedTotalSize')
			break
		case 'finalizeTask':
			assertTaskUuid(params.taskUuid)
			if (params.rootPath !== undefined) {
				assertValidString(params.rootPath, 'params.rootPath', { code: ERROR_CODES.FILENAME_INVALID })
			}
			assertValidString(params.relativeTargetPath, 'params.relativeTargetPath', { code: ERROR_CODES.FILENAME_INVALID })
			assertNonNegativeSafeInt(params.expectedTotalSize, 'params.expectedTotalSize')
			if (params.checksum !== undefined && params.checksum !== null && params.checksum !== '') {
				assertValidString(params.checksum, 'params.checksum')
			}
			break
		case 'abortTask':
		case 'cleanupTask':
			assertTaskUuid(params.taskUuid)
			if (params.rootPath !== undefined) {
				assertValidString(params.rootPath, 'params.rootPath', { code: ERROR_CODES.FILENAME_INVALID })
			}
			break
		case 'openFile':
		case 'revealFile':
			assertValidString(params.filePath, 'params.filePath', { code: ERROR_CODES.FILENAME_INVALID })
			if (params.rootPath !== undefined) {
				assertValidString(params.rootPath, 'params.rootPath', { code: ERROR_CODES.FILENAME_INVALID })
			}
			break
		case 'deleteFile':
			assertValidString(params.filePath, 'params.filePath', { code: ERROR_CODES.FILENAME_INVALID })
			assertValidString(params.rootPath, 'params.rootPath', { code: ERROR_CODES.FILENAME_INVALID })
			break
	}

	return {
		protocolVersion: msg.protocolVersion,
		reqId,
		command,
		params,
	}
}

export function formatSuccessResponse(reqId, result) {
	return {
		protocolVersion: PROTOCOL_VERSION,
		reqId,
		ok: true,
		result,
	}
}

export function formatErrorResponse(reqId, err) {
	const hostErr = err instanceof HostError ? err : mapOsError(err)
	return {
		protocolVersion: PROTOCOL_VERSION,
		reqId: reqId ?? null,
		ok: false,
		error: hostErr.toJSON(),
	}
}
