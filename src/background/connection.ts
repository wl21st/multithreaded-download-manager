import { FilenameMetadata } from "../common/task-data.js";
import { CriticalSection } from "../util/promise.js";
import { concatTypedArray } from "../util/util.js";
import { abortError, ReportedError } from "../util/error.js";
import { parseContentDispositionFilename } from "./content-disposition.js";
import { M } from "../util/webext/i18n.js";
import { cryptoRandomString } from "../common/common.js";

type TypeOfConnection = {
	new(request: Request, onFinish: () => void, options?:
		{ expectedSize?: number, requestSubstituteFilename?: boolean }): Connection
} & typeof Connection
export interface ConnectionClass extends TypeOfConnection { }

const connectionHeader = 'x-multithreaded-download-manager-' + cryptoRandomString()

const connectionInitIdMap = new Map<number, Connection>()

type OnBeforeSendHeadersDetails = Parameters<Parameters<
	typeof browser.webRequest.onBeforeSendHeaders.hasListener>[0]>[0]
type OnCompletedDetails = Parameters<Parameters<
	typeof browser.webRequest.onCompleted.hasListener>[0]>[0]
type OnErrorOccurredDetails = Parameters<Parameters<
	typeof browser.webRequest.onErrorOccurred.hasListener>[0]>[0]

export type ConnectionInfo = {
	finalURL: string
	totalSize?: number
	acceptRanges: boolean
	substituteFilename?: string
	filenameMetadata?: FilenameMetadata
}

export const MAX_CONNECTION_BUFFER_BYTES = 2 * 1024 * 1024
export const CONNECTION_LOW_WATER_BYTES = 1 * 1024 * 1024

export abstract class Connection {
	static readonly isAvailable: boolean

	static get implementations() {
		return {
			'': StreamsConnection,
			Streams: StreamsConnection,
			StreamFilter: StreamFilterConnection,
		}
	}

	private static readonly fatalErrors = new WeakSet<Error>()
	private static toFatal(e: Error) { this.fatalErrors.add(e); return e }
	static isFatal(e: Error) { return this.fatalErrors.has(e) }

	private static nextInitId = 1 // Skip 0 to exclude `Number('')`

	readonly info: Promise<ConnectionInfo | undefined>
	readonly startTime = performance.now()
	error?: Error
	lastTransferTime?: number // undefined until connected; publicly writable 

	private readonly controller = new AbortController()
	private readonly referrer: string

	constructor(request: Request, private readonly onFinish: () => void, {
		expectedSize = undefined as number | undefined,
		requestSubstituteFilename = false,
	} = {}) {
		const initId = Connection.nextInitId++
		request.headers.set(connectionHeader, '' + initId)
		connectionInitIdMap.set(initId, this)
		this.referrer = request.referrer

		this.info = (async () => {
			let response
			try {
				response = await fetch(request, { signal: this.controller.signal })
			} catch (error: any) {
				if (error && error.name === 'TypeError' &&
					('' + error.message).startsWith('NetworkError'))
					throw new ReportedError(M.e_networkError, error)
				throw error
			} finally {
				connectionInitIdMap.delete(initId)
			}
			if (!response.ok) {
				const error = new ReportedError(M.e_serverError, response.status)
				throw Connection.toFatal(error)
			}

			const info: ConnectionInfo = {
				finalURL: response.url,
				acceptRanges: false,
				substituteFilename: '',
			}
			let contentDisposition = ''
			for (const [name, value] of response.headers) {
				const lname = name.toLowerCase()
				if (lname === 'content-length' && value) {
					info.totalSize = Number(value)
					if (!Number.isSafeInteger(info.totalSize))
						info.totalSize = undefined
				} else if (lname === 'accept-ranges') {
					info.acceptRanges = value.toLowerCase() === 'bytes'
				} else if (lname === 'content-disposition') {
					contentDisposition = value
				}
			}
			if (expectedSize !== undefined && (info.totalSize !== expectedSize)) {
				throw Connection.toFatal(new ReportedError(M.e_sizeError, info.totalSize))
			}
			if (requestSubstituteFilename) {
				info.filenameMetadata = parseContentDispositionFilename(contentDisposition)
				info.substituteFilename = info.filenameMetadata?.name
			}
			this.lastTransferTime = performance.now()
			this.onResponse(response)
			return info
		})().catch(error => { this.abortWithError(error); return undefined })
	}

	protected onResponse(_response: Response) { }

	protected pendingData: Uint8Array[] = []
	protected done = false
	private _bufferedBytes = 0
	private bufferPaused = false
	private externalPaused = false
	protected paused = false
	onDataAvailable?: () => void

	get bufferedBytes() { return this._bufferedBytes }
	get isPaused() { return this.paused }
	get isDone() { return this.done }

	setPaused(paused: boolean) {
		this.externalPaused = paused
		this.applyPauseState()
	}

	private applyPauseState() {
		const next = this.externalPaused || this.bufferPaused
		if (next === this.paused) return
		this.paused = next
		this.onPauseChanged(next)
	}

	protected onPauseChanged(_paused: boolean) { }

	protected enqueuePendingData(chunk: Uint8Array) {
		if (!chunk.byteLength) return
		this.pendingData.push(chunk)
		this._bufferedBytes += chunk.byteLength
		if (this._bufferedBytes >= MAX_CONNECTION_BUFFER_BYTES) {
			this.bufferPaused = true
			this.applyPauseState()
		}
		if (this.onDataAvailable) this.onDataAvailable()
	}

	prepare(): void | Promise<void> { }

	read(maxBytes?: number) {
		if (!this._bufferedBytes || !this.pendingData.length) {
			return this.done ? undefined : new Uint8Array()
		}
		let result: Uint8Array
		if (maxBytes === undefined || maxBytes <= 0 || maxBytes >= this._bufferedBytes) {
			result = this.pendingData.length === 1
				? this.pendingData[0]
				: concatTypedArray(this.pendingData)!
			this.pendingData = []
			this._bufferedBytes = 0
		} else if (this.pendingData[0].byteLength === maxBytes) {
			result = this.pendingData.shift()!
			this._bufferedBytes -= maxBytes
		} else if (this.pendingData[0].byteLength > maxBytes) {
			const head = this.pendingData[0]
			result = head.subarray(0, maxBytes)
			this.pendingData[0] = head.subarray(maxBytes)
			this._bufferedBytes -= maxBytes
		} else {
			result = new Uint8Array(maxBytes)
			let offset = 0
			let consumed = 0
			while (offset < maxBytes && consumed < this.pendingData.length) {
				const head = this.pendingData[consumed]
				const need = maxBytes - offset
				if (head.byteLength <= need) {
					result.set(head, offset)
					offset += head.byteLength
					consumed++
				} else {
					result.set(head.subarray(0, need), offset)
					this.pendingData[consumed] = head.subarray(need)
					offset += need
				}
			}
			if (consumed > 0) {
				this.pendingData.splice(0, consumed)
			}
			this._bufferedBytes -= offset
		}
		if (this.bufferPaused && this._bufferedBytes <= CONNECTION_LOW_WATER_BYTES) {
			this.bufferPaused = false
			this.applyPauseState()
		}
		return result
	}

	abort() { this.controller.abort() }
	abortWithError(e: Error) { if (!this.error) this.error = e; this.abort() }

	onBeforeSendHeaders({ requestHeaders }: OnBeforeSendHeadersDetails) {
		const newHeaders = requestHeaders!.filter(header => {
			const lname = header.name.toLowerCase()
			return lname !== connectionHeader
				&& lname !== 'accept-encoding' && lname !== 'origin'
				&& lname !== 'referer'
		})
		if (this.referrer) newHeaders.push({ name: 'Referer', value: this.referrer })
		return { requestHeaders: newHeaders }
	}

	async onStopped(details: OnCompletedDetails | OnErrorOccurredDetails) {
		await this.info
		if (!this.error) {
			if (this.controller.signal.aborted)
				this.error = abortError()
			else if ('error' in details)
				this.error = new ReportedError(M.e_networkError, details.error)
		}
		this.onFinish()
	}
}

const connectionRequestIdMap = new Map<string, Connection>()
const connectionRequestFilter: browser.webRequest.RequestFilter = {
	urls: ['<all_urls>'], types: ['xmlhttprequest'],
}

browser.webRequest.onBeforeSendHeaders.addListener(details => {
	for (const header of details.requestHeaders!) {
		if (header.name.toLowerCase() === connectionHeader) {
			const initId = Number(header.value)
			const connection = connectionInitIdMap.get(initId)
			if (connection) {
				connectionRequestIdMap.set(details.requestId, connection)
				return connection.onBeforeSendHeaders(details)
			}
		}
	}
	return {}
}, connectionRequestFilter, ['requestHeaders', 'blocking'])

function onRequestStopped(details: OnCompletedDetails | OnErrorOccurredDetails) {
	const connection = connectionRequestIdMap.get(details.requestId)
	if (!connection) return
	connectionRequestIdMap.delete(details.requestId)
	connection.onStopped(details)
}
browser.webRequest.onErrorOccurred.addListener(onRequestStopped, connectionRequestFilter)
browser.webRequest.onCompleted.addListener(onRequestStopped, connectionRequestFilter)


export class StreamsConnection extends Connection {
	static readonly isAvailable = 'ReadableStream' in window && 'body' in Response.prototype

	private reader?: ReadableStreamDefaultReader<Uint8Array>
	private readonly criticalSection = new CriticalSection

	protected onResponse({ body }: Response) {
		this.reader = body!.getReader()
		if (!this.paused) void this.prepare()
	}

	protected onPauseChanged(paused: boolean) {
		if (!paused && this.reader && !this.done) {
			void this.prepare()
		}
	}

	prepare() {
		// Drain continuously while unpaused when event-driven reader (onDataAvailable) is attached;
		// otherwise spawn one read() per call for timer-driven legacy storage.
		if (this.paused || !this.reader || this.done) return
		return this.criticalSection.sync(async () => {
			while (!this.paused && this.reader && !this.done) {
				try {
					const { value } = await this.reader.read()
					if (value) {
						this.enqueuePendingData(value)
						if (!this.onDataAvailable) break
					} else {
						this.done = true
						if (this.onDataAvailable) this.onDataAvailable()
						break
					}
				} catch {
					this.done = true
					if (this.onDataAvailable) this.onDataAvailable()
					break
				}
			}
		})
	}

	abort() {
		try {
			if (this.reader) void this.reader.cancel()
		} catch (error) { console.error(error) }
		super.abort()
	}
}

export class StreamFilterConnection extends Connection {
	static readonly isAvailable = true

	private filter?: browser.webRequest.StreamFilter
	private filterSuspended = false

	protected onPauseChanged(paused: boolean) {
		const filter = this.filter
		if (!filter) return
		try {
			if (paused && !this.filterSuspended && filter.status === 'transferringdata') {
				filter.suspend()
				this.filterSuspended = true
			} else if (!paused && this.filterSuspended && filter.status === 'suspended') {
				filter.resume()
				this.filterSuspended = false
			}
		} catch { }
	}

	onBeforeSendHeaders(details: OnBeforeSendHeadersDetails) {
		const result = super.onBeforeSendHeaders(details)
		const filter = browser.webRequest.filterResponseData(
			details.requestId) as browser.webRequest.StreamFilter
		this.filter = filter
		filter.ondata = ({ data }) => {
			// Possible but unlikely to get data before this.info resolves.
			this.enqueuePendingData(new Uint8Array(data))
		}
		filter.onstop = filter.onerror = e => {
			console.warn(e); this.done = true; this.filter = undefined
			if (this.onDataAvailable) this.onDataAvailable()
			try { filter.close() } catch { }
		}
		if (this.paused) this.onPauseChanged(true)
		return result
	}
}