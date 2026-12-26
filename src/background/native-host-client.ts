import { DestinationMode } from "../common/settings.js";
import { ExtendableError } from "../util/error.js";
import { SimpleEventListener } from "../util/event.js";

export const NATIVE_HOST_NAME = 'multithreaded_download_manager_host'
export const PROTOCOL_VERSION = 1
export const MAX_WRITE_CHUNK_BYTES = 512 * 1024
const LEGACY_WRITE_CHUNK_BYTES = 256 * 1024

export interface NativeHostTimeouts {
	quickMs: number
	longMs: number
}

export const DEFAULT_NATIVE_HOST_TIMEOUTS: NativeHostTimeouts = {
	quickMs: 30_000,
	longMs: 10 * 60_000,
}
const LONG_REQUEST_COMMANDS = new Set(['verifyChecksum', 'finalizeTask'])
const UNBOUNDED_REQUEST_COMMANDS = new Set(['pickFolder'])

export type NativeHostErrorCode =
	| 'DISK_FULL'
	| 'VOLUME_UNAVAILABLE'
	| 'PERMISSION_DENIED'
	| 'HELPER_UNAVAILABLE'
	| 'HELPER_DISCONNECTED'
	| 'PROTOCOL_MISMATCH'
	| 'PATH_CONFINEMENT'
	| 'CROSS_DEVICE_FINALIZE'
	| 'FILENAME_INVALID'
	| 'CONFLICT'
	| 'RECOVERY_MISMATCH'
	| 'CHECKSUM_MISMATCH'
	| 'FILE_NOT_FOUND'
	| 'PICKER_UNAVAILABLE'
	| 'INVALID_REQUEST'
	| 'IO_ERROR'
	| 'HELPER_TIMEOUT'

export class NativeHostError extends ExtendableError {
	constructor(
		readonly code: NativeHostErrorCode,
		message: string,
		readonly details?: unknown,
	) {
		super(message)
	}
}

export function isNativeHostError(err: unknown, code?: NativeHostErrorCode): err is NativeHostError {
	return err instanceof NativeHostError && (!code || err.code === code)
}

const BASE64_ALPHABET = new TextEncoder().encode(
	'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
)
const ASCII_DECODER = new TextDecoder('ascii')

export function uint8ArrayToBase64(data: Uint8Array): string {
	const toBase64 = (data as Uint8Array & { toBase64?: () => string }).toBase64
	if (typeof toBase64 === 'function') {
		return toBase64.call(data)
	}
	const len = data.length
	if (len === 0) return ''
	const out = new Uint8Array(Math.ceil(len / 3) * 4)
	let outIdx = 0
	let i = 0
	const fullEnd = len - (len % 3)
	while (i < fullEnd) {
		const n = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2]
		out[outIdx++] = BASE64_ALPHABET[(n >>> 18) & 63]
		out[outIdx++] = BASE64_ALPHABET[(n >>> 12) & 63]
		out[outIdx++] = BASE64_ALPHABET[(n >>> 6) & 63]
		out[outIdx++] = BASE64_ALPHABET[n & 63]
		i += 3
	}
	const rem = len - fullEnd
	if (rem === 1) {
		const n = data[i]
		out[outIdx++] = BASE64_ALPHABET[n >>> 2]
		out[outIdx++] = BASE64_ALPHABET[(n << 4) & 63]
		out[outIdx++] = 61 // '='
		out[outIdx++] = 61
	} else if (rem === 2) {
		const n = (data[i] << 8) | data[i + 1]
		out[outIdx++] = BASE64_ALPHABET[n >>> 10]
		out[outIdx++] = BASE64_ALPHABET[(n >>> 4) & 63]
		out[outIdx++] = BASE64_ALPHABET[(n << 2) & 63]
		out[outIdx++] = 61
	}
	return ASCII_DECODER.decode(out)
}

export interface PingResult {
	protocolVersion: number
	platform: string
	nodeVersion: string
	pid: number
}

export interface SystemDownloadsResult {
	path: string
	source: string
}

export interface PickFolderResult {
	cancelled: boolean
	path?: string
}

export interface ValidateDestinationResult {
	valid: boolean
	mode: DestinationMode
	source: string
	baseRoot: string
	rootPath: string
	realRoot: string
	deviceId: string
	promotedFromSubfolder: boolean
	freeBytes?: number
}

export interface OpenTaskResult {
	maxWriteChunkBytes?: number
	taskUuid: string
	realRoot: string
	deviceId: string
	freeBytes?: number
	partialPath: string
	metaPath: string
	committedRanges: [number, number][]
	partialSize: number
}

export interface CheckpointResult {
	committedRanges: [number, number][]
	partialSize: number
}

export interface VerifyChecksumResult {
	algorithm: 'sha1' | 'sha256'
	hex: string
	verified: boolean
}

export interface FinalizeTaskResult {
	completedFilePath: string
	finalRelativePath: string
	size: number
}

interface PendingRequest {
	resolve: (value: any) => void
	reject: (error: Error) => void
}

function classifyDisconnectError(port: browser.runtime.Port | undefined, fallbackMsg?: string): NativeHostError {
	const raw = (port && (port as any).error && (port as any).error.message) ||
		(typeof browser !== 'undefined' && (browser.runtime as any).lastError && (browser.runtime as any).lastError.message) ||
		fallbackMsg || ''
	if (/no such native application|cannot find|not found|specified native messaging host not found|unavailable/i.test(raw)) {
		return new NativeHostError(
			'HELPER_UNAVAILABLE',
			'Direct-storage native helper is not installed or unavailable. Install and verify the companion helper in Options.'
		)
	}
	return new NativeHostError(
		'HELPER_DISCONNECTED',
		raw ? `Direct-storage helper disconnected: ${raw}` : 'Direct-storage helper disconnected unexpectedly.'
	)
}

export class NativeHostClient {
	private port?: browser.runtime.Port
	private advertisedWriteLimit = LEGACY_WRITE_CHUNK_BYTES
	get maxWriteChunkBytes() {
		return this.port ? this.advertisedWriteLimit : LEGACY_WRITE_CHUNK_BYTES
	}
	private nextReqId = 1
	private readonly pending = new Map<string, PendingRequest>()
	readonly onDisconnect = new SimpleEventListener<[NativeHostError]>()

	constructor(private readonly timeouts: NativeHostTimeouts = DEFAULT_NATIVE_HOST_TIMEOUTS) { }

	private readonly messageListener = (msg: any) => {
		if (!msg || typeof msg !== 'object') return
		const reqId = msg.reqId !== undefined && msg.reqId !== null ? String(msg.reqId) : undefined
		if (!reqId) {
			if (msg.ok === false && msg.error) {
				const err = new NativeHostError(
					(msg.error.code as NativeHostErrorCode) || 'IO_ERROR',
					String(msg.error.message || 'Native host framing error'),
					msg.error.details
				)
				this.rejectAllPending(err)
			}
			return
		}
		const entry = this.pending.get(reqId)
		if (!entry) return
		this.pending.delete(reqId)

		if (msg.protocolVersion !== PROTOCOL_VERSION) {
			entry.reject(new NativeHostError(
				'PROTOCOL_MISMATCH',
				`Helper protocol version mismatch (expected ${PROTOCOL_VERSION}, got ${String(msg.protocolVersion)})`
			))
			return
		}
		if (msg.ok) {
			entry.resolve(msg.result)
		} else {
			const code = (msg.error && msg.error.code as NativeHostErrorCode) || 'IO_ERROR'
			const message = (msg.error && msg.error.message) || 'Native helper request failed'
			entry.reject(new NativeHostError(code, String(message), msg.error && msg.error.details))
		}
	}

	private readonly disconnectListener = (port: browser.runtime.Port) => {
		if (this.port !== port) return
		this.cleanupPortListeners(port)
		this.port = undefined
		const err = classifyDisconnectError(port)
		this.rejectAllPending(err)
		this.onDisconnect.dispatch(err)
	}

	private cleanupPortListeners(port: browser.runtime.Port) {
		try { port.onMessage.removeListener(this.messageListener) } catch { }
		try { port.onDisconnect.removeListener(this.disconnectListener) } catch { }
	}

	private rejectAllPending(err: Error) {
		for (const entry of this.pending.values()) {
			entry.reject(err)
		}
		this.pending.clear()
	}

	private ensureConnected(): browser.runtime.Port {
		if (this.port) return this.port
		if (typeof browser === 'undefined' || !browser.runtime || typeof browser.runtime.connectNative !== 'function') {
			throw new NativeHostError(
				'HELPER_UNAVAILABLE',
				'Firefox Native Messaging API is unavailable in this environment.'
			)
		}
		let port: browser.runtime.Port
		try {
			port = browser.runtime.connectNative(NATIVE_HOST_NAME)
		} catch (err: any) {
			throw classifyDisconnectError(undefined, err && err.message)
		}
		port.onMessage.addListener(this.messageListener)
		port.onDisconnect.addListener(this.disconnectListener)
		this.advertisedWriteLimit = LEGACY_WRITE_CHUNK_BYTES
		this.port = port
		return port
	}

	request<T>(command: string, params: Record<string, unknown> = {}): Promise<T> {
		let port: browser.runtime.Port
		try {
			port = this.ensureConnected()
		} catch (err) {
			return Promise.reject(err)
		}
		const reqId = String(this.nextReqId++)
		const bound = this.boundFor(command)
		let timer: ReturnType<typeof setTimeout> | undefined
		return new Promise<T>((resolve, reject) => {
			this.pending.set(reqId, {
				resolve: value => { clearTimeout(timer); resolve(value) },
				reject: error => { clearTimeout(timer); reject(error) },
			})
			if (bound !== undefined) {
				timer = setTimeout(() => this.expire(reqId, port, command), bound)
			}
			try {
				port.postMessage({
					protocolVersion: PROTOCOL_VERSION,
					reqId,
					command,
					params,
				})
			} catch (err: any) {
				this.pending.delete(reqId)
				clearTimeout(timer)
				const wrapped = classifyDisconnectError(port, err && err.message)
				if (this.port === port) {
					this.cleanupPortListeners(port)
					this.port = undefined
					this.rejectAllPending(wrapped)
					this.onDisconnect.dispatch(wrapped)
				}
				reject(wrapped)
			}
		})
	}

	private boundFor(command: string): number | undefined {
		if (UNBOUNDED_REQUEST_COMMANDS.has(command)) return undefined
		return LONG_REQUEST_COMMANDS.has(command) ? this.timeouts.longMs : this.timeouts.quickMs
	}

	private expire(reqId: string, port: browser.runtime.Port, command: string) {
		const entry = this.pending.get(reqId)
		if (!entry) return
		this.pending.delete(reqId)
		entry.reject(new NativeHostError(
			'HELPER_TIMEOUT',
			`Native helper stopped responding during ${command}.`,
		))
		if (this.port === port) this.disconnect()
	}

	disconnect() {
		const port = this.port
		if (!port) return
		this.cleanupPortListeners(port)
		this.port = undefined
		try { port.disconnect() } catch { }
		const err = new NativeHostError('HELPER_DISCONNECTED', 'Native helper connection closed')
		this.rejectAllPending(err)
		this.onDisconnect.dispatch(err)
	}

	ping() {
		return this.request<PingResult>('ping', {})
	}

	resolveSystemDownloads() {
		return this.request<SystemDownloadsResult>('resolveSystemDownloads', {})
	}

	pickFolder(initialPath?: string) {
		return this.request<PickFolderResult>('pickFolder', initialPath ? { initialPath } : {})
	}

	validateDestination(params: {
		destinationMode: DestinationMode
		destinationPath?: string
		destinationSubfolder?: string
	}) {
		return this.request<ValidateDestinationResult>('validateDestination', params)
	}

	async openTask(params: {
		taskUuid: string
		taskId?: number
		rootPath: string
		isResume: boolean
		expectedTotalSize?: number
	}) {
		const opening = this.request<OpenTaskResult>('openTask', params)
		const port = this.port
		const result = await opening
		const limit = result.maxWriteChunkBytes
		if (this.port === port) {
			this.advertisedWriteLimit = typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0
				? Math.min(limit, MAX_WRITE_CHUNK_BYTES)
				: LEGACY_WRITE_CHUNK_BYTES
		}
		return result
	}

	writeChunk(params: { taskUuid: string; offset: number; data: Uint8Array }) {
		const limit = this.maxWriteChunkBytes
		if (params.data.byteLength > limit) {
			return Promise.reject(new NativeHostError(
				'INVALID_REQUEST',
				`Write chunk (${params.data.byteLength} bytes) exceeds ${limit}-byte frame limit`
			))
		}
		return this.request<{ bytesWritten: number }>('writeChunk', {
			taskUuid: params.taskUuid,
			offset: params.offset,
			dataBase64: uint8ArrayToBase64(params.data),
		})
	}

	checkpoint(params: { taskUuid: string; totalSize?: number }) {
		return this.request<CheckpointResult>('checkpoint', params)
	}

	verifyChecksum(params: {
		taskUuid: string
		algorithm: 'sha1' | 'sha256'
		expectedHex?: string
		expectedTotalSize?: number
	}) {
		return this.request<VerifyChecksumResult>('verifyChecksum', params)
	}

	finalizeTask(params: {
		taskUuid: string
		rootPath?: string
		relativeTargetPath: string
		expectedTotalSize: number
		checksum?: string
	}) {
		return this.request<FinalizeTaskResult>('finalizeTask', params)
	}

	abortTask(params: { taskUuid: string }) {
		return this.request<{ aborted: boolean }>('abortTask', params)
	}

	cleanupTask(params: { taskUuid: string; rootPath?: string }) {
		return this.request<{ cleaned: boolean }>('cleanupTask', params)
	}

	openFile(params: { filePath: string; rootPath?: string }) {
		return this.request<{ opened: boolean }>('openFile', params)
	}

	revealFile(params: { filePath: string; rootPath?: string }) {
		return this.request<{ revealed: boolean }>('revealFile', params)
	}

	deleteFile(params: { filePath: string; rootPath: string }) {
		return this.request<{ deleted: boolean }>('deleteFile', params)
	}
}

export const nativeHostClient = new NativeHostClient()
