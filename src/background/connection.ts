import { FilenameMetadata } from "../common/task-data.js";
import { CriticalSection } from "../util/promise.js";
import { abortError, ReportedError } from "../util/error.js";
import { parseContentDispositionFilename } from "./content-disposition.js";
import { M } from "../util/webext/i18n.js";
import { cryptoRandomString } from "../common/common.js";

type ConnectionOptions = {
	expectedSize?: number
	expectedRange?: { start: number, end: number, totalSize: number }
	requestSubstituteFilename?: boolean
}

type TypeOfConnection = {
	new(request: Request, onFinish: () => void, options?: ConnectionOptions): Connection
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
		expectedSize,
		expectedRange,
		requestSubstituteFilename = false,
	}: ConnectionOptions = {}) {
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
			const expectedBodySize = expectedRange ? expectedRange.end - expectedRange.start + 1 : expectedSize
			if (expectedRange) {
				const contentRange = response.headers.get('Content-Range')
				const range = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(contentRange ?? '')
				const encoding = response.headers.get('Content-Encoding')
				if (response.status !== 206 || !range ||
					Number(range[1]) !== expectedRange.start || Number(range[2]) !== expectedRange.end ||
					(range[3] !== '*' && Number(range[3]) !== expectedRange.totalSize) ||
					(encoding && encoding.toLowerCase() !== 'identity')) {
					throw Connection.toFatal(new ReportedError(M.e_sizeError, contentRange ?? response.status))
				}
				if (!response.headers.has('Content-Length')) {
					info.totalSize = expectedBodySize
				}
			}
			if (expectedBodySize !== undefined && info.totalSize !== expectedBodySize) {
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

	private readonly pendingData: { data: Uint8Array, receivedAt: number }[] = []
	protected done = false
	private _bufferedBytes = 0
	private bufferPaused = false
	private externalPaused = false
	protected paused = false
	onDataAvailable?: () => void

	get bufferedBytes() { return this._bufferedBytes }
	get bufferedSince() { return this.pendingData[0]?.receivedAt ?? Infinity }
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
		if (!next && this.lastTransferTime !== undefined) this.lastTransferTime = performance.now()
		this.onPauseChanged(next)
	}

	protected onPauseChanged(_paused: boolean) { }

	protected enqueuePendingData(chunk: Uint8Array) {
		if (!chunk.byteLength) return
		const receivedAt = this.lastTransferTime = performance.now()
		this.pendingData.push({ data: chunk, receivedAt })
		this._bufferedBytes += chunk.byteLength
		if (this._bufferedBytes >= MAX_CONNECTION_BUFFER_BYTES) {
			this.bufferPaused = true
			this.applyPauseState()
		}
		if (this.onDataAvailable) this.onDataAvailable()
	}

	prepare(): void | Promise<void> { }

	read(maxBytes?: number) {
		if (!this._bufferedBytes) {
			return this.done ? undefined : new Uint8Array()
		}
		const size = maxBytes !== undefined && maxBytes > 0 ? Math.min(maxBytes, this._bufferedBytes) : this._bufferedBytes
		const first = this.pendingData[0]
		let result: Uint8Array
		if (first.data.byteLength === size) {
			result = first.data
			this.pendingData.shift()
		} else if (first.data.byteLength > size) {
			result = first.data.subarray(0, size)
			first.data = first.data.subarray(size)
		} else {
			result = new Uint8Array(size)
			let offset = 0
			let consumed = 0
			while (offset < size) {
				const entry = this.pendingData[consumed]
				const { data } = entry
				const need = size - offset
				if (data.byteLength <= need) {
					result.set(data, offset)
					offset += data.byteLength
					consumed++
				} else {
					result.set(data.subarray(0, need), offset)
					entry.data = data.subarray(need)
					offset += need
				}
			}
			if (consumed === this.pendingData.length) this.pendingData.length = 0
			else this.pendingData.splice(0, consumed)
		}
		this._bufferedBytes -= size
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
	if (!connectionInitIdMap.size) return {}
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
	connection.onStopped(details).catch(error => console.error(error))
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
		const finishFilter = () => {
			this.done = true; this.filter = undefined
			if (this.onDataAvailable) this.onDataAvailable()
			try { filter.close() } catch { }
		}
		filter.onstop = e => {
			if (filter.error) console.warn(e)
			finishFilter()
		}
		filter.onerror = e => {
			console.warn(e)
			finishFilter()
		}
		if (this.paused) this.onPauseChanged(true)
		return result
	}
}