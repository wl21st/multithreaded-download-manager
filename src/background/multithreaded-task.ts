import {
	DownloadState, MultithreadedTaskData, TaskProgressItems
} from "../common/task-data.js";
import { ChunkStorage, ChunkStorageClass, ChunkStorageWriter } from "./chunk-storage.js";
import { DIRECT_MAX_INFLIGHT_BYTES, DIRECT_MAX_WRITE_FRAME_BYTES, DirectFileChunkStorage } from "./direct-chunk-storage.js";
import { Connection, ConnectionClass, StreamFilterConnection } from "./connection.js";
import { Task } from "./task.js";
import { assert, ReportedError, isAbortError, abortError } from "../util/error.js";
import { setImmediate } from "../util/set-immediate.js"
import { Timer, CriticalSection } from "../util/promise.js";
import { browserDownloadResult, cancelBrowserDownloadResult } from "./browser-download.js";
import { removeBrowserDownload } from "../common/common.js";
import { M } from "../util/webext/i18n.js";
import { isNativeHostError } from "./native-host-client.js";
import { measureSegmentedLegacyBytes, streamLegacyTaskToDirectStorage } from "./legacy-migration.js";
import { resolveFilename, platformOS } from "./filename-template.js";
import { fallbackFilename, sanitizeFilenamePath, isFilenameRejection, filenameDiagnostic, hasMeaningfulFilename } from "./filename.js";
import { NETWORK_OPTIONS_KEYS } from "../common/settings.js";
import { S } from "./settings.js";
import { SiteHandlerInvoker } from "./site-handler.js";
import { Sha1 } from "../lib/asmcrypto.js/hash/sha1/sha1.js";
import { Sha256 } from "../lib/asmcrypto.js/hash/sha256/sha256.js";

function getPreferredClass<
	V extends { readonly isAvailable: boolean }, K extends string
>(
	implementations: { [key in K]: V }, preference: string) {
	if (Object.prototype.hasOwnProperty.call(implementations, preference)) {
		const impl = implementations[preference as K]
		if (impl.isAvailable) return impl
	}
	return undefined
}

export class MultithreadedTask extends Task<MultithreadedTaskData> {
	private chunkStorageClass!: ChunkStorageClass
	private readonly connectionClass: ConnectionClass =
		MultithreadedTask.getPreferredConnectionClass() || StreamFilterConnection

	static getPreferredConnectionClass() {
		return getPreferredClass(Connection.implementations, S.connectionAPI)
	}

	// assert(firstChunk && lastChunk || !firstChunk && !lastChunk)
	// The first Chunk starting at 0 with the initial connection
	private firstChunk?: Chunk
	// Marks the end of the file, or Infinity if the size is unknown
	// Has no size or connection.
	private lastChunk?: Chunk

	private initialConnection?: Connection
	private readonly connections = new Map<Connection, Chunk>()
	private currentMaxThreads = 1
	private currentWarnings = 0
	private chunkStorage!: ChunkStorage

	private finalization?: Promise<void>
	private removed = false
	private activeBrowserDownloadId?: number
	private directStart?: object
	private legacyMigrationInProgress = false
	private directPumpActive = false
	private directPumpQueued = false
	private directQueuedBytes = 0
	private readonly directWrites = new Set<Promise<void>>()

	private static readonly startingDirectTasks = new Set<MultithreadedTask>()
	private static readonly MAX_DIRECT_TASK_BUFFERED_BYTES = 8 * 1024 * 1024

	private currentSize = 0
	private startTime?: number
	private startSize = 0
	private lastFlushTime = 0
	private lastFlushInterval = Infinity
	private lastFlushIntervalScaled = Infinity

	private readonly siteHandlerInvoker = new SiteHandlerInvoker()
	private checksumSentry = {}

	get averageSpeed() {
		return this.startTime === undefined ? undefined :
			(this.currentSize - this.startSize) /
			((performance.now() - this.startTime) / 1000)
	}

	private readonly updatedChunks = new Set<Chunk>()

	private readonly timer = new Timer(async () => {
		if (this.data.state !== 'downloading') return
		const connections = [...this.connections.keys()]
		for (const connection of connections)
			connection.prepare()

		// delay of prepare() is estimated to be 2 * setImmediate
		await new Promise<void>(setImmediate)
		await new Promise<void>(setImmediate)

		if (this.data.state !== 'downloading') return
		const now = performance.now()
		const directStorage = this.getDirectStorage()
		if (directStorage) {
			for (const conn of connections) {
				this.checkConnectionTimeout(conn, now)
			}
			this.scheduleDirectPump()
			void directStorage.maybeCheckpoint(this.data.totalSize).catch(error => this.failStorage(error))
			return
		}

		const promises = connections.map(c => this.pipeConnectionToChunk(c, now))
		if (!this.updatedChunks.size) return

		const chunks = [...this.updatedChunks]
		this.updatedChunks.clear()
		const firstChunkSentry = this.firstChunk
		setTimeout(() => {
			if (firstChunkSentry !== this.firstChunk) return
			this.syncProgress(this.getProgress(chunks))
		}, 200)

		await Promise.all(promises)

		const { flushInterval } = this.chunkStorage
		if (flushInterval !== this.lastFlushInterval) {
			this.lastFlushInterval = flushInterval
			this.lastFlushIntervalScaled = flushInterval * 1000 - 100
			this.logger.i(M('i_segmentsInterval', flushInterval))
		}
		if (now - this.lastFlushTime > this.lastFlushIntervalScaled) {
			this.lastFlushTime = now
			for (const chunk of this.connections.values())
				void chunk.writer.flush()
		}
		this.persistChunks()
	}, 1000)

	private readonly cachedConnectionTimes = new class {
		private data: { start: number, time: number }[] = Array(16)
		private position = 0

		push(item: { start: number, time: number }) {
			this.data[this.position] = item
			this.position++
			if (this.position >= this.data.length) this.position = 0
		}

		average() {
			const now = performance.now()
			let total = 0
			let weights = 0
			for (const v of this.data) {
				if (!v) continue
				const weight = 1 / Math.max(now - v.start, 1)
				weights += weight
				total += weight * v.time
			}
			return weights ? total / weights : 0 // default to zero connection time
		}

		clear() { this.data = Array(this.data.length) }
	}

	private static remainingSimultaneousTasks() {
		let n = S.simultaneousTasks
		if (n === '') return Infinity
		n -= this.startingDirectTasks.size
		for (const task of Task.list)
			if (task.data.type === this.name && task.data.state === 'downloading')
				n--
		return n
	}

	private static readonly startQueuedTasksTimer = new Timer(() => {
		const n = MultithreadedTask.remainingSimultaneousTasks()
		if (n <= 0) return
		Task.list.filter(v => v.data.type === MultithreadedTask.name &&
			v.data.state === 'queued').sort((v0, v1) => v0.id - v1.id)
			.slice(0, n).forEach(v => v.start())
	}, 0)

	static readonly initialization = Task.initialization.then(() => {
		MultithreadedTask.startQueuedTasksTimer.startOnce()
	})

	private getDirectStorage(): DirectFileChunkStorage | undefined {
		return this.chunkStorage instanceof DirectFileChunkStorage ? this.chunkStorage : undefined
	}

	private rebuildChunksFromRanges(
		directStorage: DirectFileChunkStorage,
		committedRanges: [number, number][],
		totalSize: number,
	) {
		if (!committedRanges.length) return
		const sorted = [...committedRanges].sort((a, b) => a[0] - b[0])
		let prev: Chunk | undefined
		this.currentSize = 0
		if (sorted[0][0] > 0) {
			prev = new Chunk(undefined, new DirectFileChunkStorage.Writer(directStorage, 0, 0))
			this.firstChunk = prev
		}
		for (const [start, len] of sorted) {
			const writer = new DirectFileChunkStorage.Writer(directStorage, start, len)
			prev = new Chunk(prev, writer)
			if (!this.firstChunk) this.firstChunk = prev
			this.currentSize += prev.currentSize
		}
		this.lastChunk = new Chunk(prev, new ChunkStorageWriter(undefined, totalSize))
	}

	async init(isLoaded: boolean) {
		this.logger.i(M(isLoaded ? 'i_load' : 'i_create', this.id), this.data)

		for (const key of NETWORK_OPTIONS_KEYS)
			if (this.data[key] === undefined)
				Object.assign(this.data, { [key]: S[key] })

		// New tasks always default to DirectFile and never silently fall back to IndexedDB.
		const dataRW: MultithreadedTaskData = this.data
		if (!this.data.storageAPI)
			dataRW.storageAPI = 'DirectFile'
		const chunkStorageClass = getPreferredClass(ChunkStorage.implementations,
			this.data.storageAPI!)
		let initError: Error | undefined
		if (!chunkStorageClass) {
			initError = new ReportedError(M.e_APIUnsupported, this.data.storageAPI)
		}

		this.chunkStorageClass = chunkStorageClass || ChunkStorage.implementations.DirectFile
		this.chunkStorage = new this.chunkStorageClass(this.id)
		this.chunkStorage.onError.listen(error => this.failStorage(error))
		if (!initError || chunkStorageClass) {
			await this.chunkStorage.init(isLoaded)
		}

		const directStorage = this.getDirectStorage()
		if (directStorage && this.data.destination) {
			directStorage.setDestination(this.data.destination)
			if (isLoaded && this.data.state === 'completed' && this.data.completedFilePath) {
				void directStorage.acknowledgePublication().catch(() => { })
			}
		}

		if (isLoaded && this.data.totalSize !== undefined) {
			if (DownloadState.areChunksFinished(this.data.state) || this.data.finalizationReady) {
				this.firstChunk = new Chunk(undefined,
					new ChunkStorageWriter(undefined, 0, this.data.totalSize))
				this.lastChunk = new Chunk(this.firstChunk,
					new ChunkStorageWriter(undefined, this.data.totalSize))
				this.currentSize = this.data.totalSize
			} else if (this.data.canResume && !directStorage && chunkStorageClass) {
				let chunk: Chunk | undefined = undefined
				this.currentSize = 0
				for (const w of (await this.chunkStorage.load(this.data.totalSize))
					.sort((v0, v1) => v0.startPosition - v1.startPosition)) {
					chunk = new Chunk(chunk, w)
					if (!this.firstChunk) this.firstChunk = chunk
					this.currentSize += chunk.currentSize
				}
				if (chunk) this.lastChunk = new Chunk(chunk,
					new ChunkStorageWriter(undefined, this.data.totalSize))
			}
		}

		let blockAutoStartForLegacy = false
		if (isLoaded && !directStorage && this.data.state !== 'completed' &&
			(this.data.storageAPI === 'SegmentedFile' || this.data.storageAPI === 'MutableFile')) {
			const stagedBytes = this.data.storageAPI === 'SegmentedFile'
				? await measureSegmentedLegacyBytes(this.id)
				: (this.currentSize || (this.data.finalizationReady ? (this.data.totalSize || 0) : 0))
			if (stagedBytes > 0 || this.data.finalizationReady) {
				blockAutoStartForLegacy = true
				Object.assign(dataRW, {
					legacyTransitionState: 'pending',
					legacyStagedBytes: stagedBytes,
					legacyStorageAPI: this.data.storageAPI,
				})
				if (DownloadState.isProgressing(this.data.state)) {
					Object.assign(dataRW, { state: 'paused' })
				}
			}
		}

		if (DownloadState.isProgressing(this.data.state) &&
			this.data.state !== 'queued' && !blockAutoStartForLegacy) {
			Object.assign(this.data, { state: 'paused' })
			if (!initError) this.start()
		}

		if (!isLoaded) this.update({}) // persist
		if (initError && !blockAutoStartForLegacy) setImmediate(() => this.fail(initError!))
	}

	private * getChunks() {
		// [firstChunk, lastChunk)
		// [] if !firstChunk && !lastChunk
		for (let chunk = this.firstChunk;
			chunk !== this.lastChunk; chunk = chunk!.next)
			yield chunk!
	}

	async start() {
		if (this.removed || this.directStart || this.legacyMigrationInProgress || !DownloadState.canStart(this.data.state)) return
		if (this.data.legacyTransitionState === 'pending') {
			this.fail(new ReportedError(
				M.e_legacyTransitionRequired ||
				'Legacy browser-staged download requires Migrate to Direct Storage, Restart on Direct Storage, or Finish Legacy Export.'
			))
			return
		}
		if (this.data.finalizationReady) return this.saveFile()
		if (MultithreadedTask.remainingSimultaneousTasks() <= 0) {
			this.logger.i(M.i_queue)
			if (this.data.state !== 'queued')
				this.update({ state: 'queued' })
			return
		}

		const directStorage = this.getDirectStorage()
		if (directStorage) {
			const start = this.directStart = {}
			MultithreadedTask.startingDirectTasks.add(this)
			try {
				await this.flushBeforeRemove.sync(async () => {
					if (this.directStart !== start) return
					const totalSize = this.data.totalSize
					const isResume = Boolean(this.data.destination && this.data.canResume && totalSize !== undefined)
					const opened = await directStorage.openForTransfer({ isResume, expectedTotalSize: totalSize })
					if (this.directStart !== start) return
					this.update({ destination: opened.destination })
					if (isResume && totalSize !== undefined) {
						this.firstChunk = undefined
						this.lastChunk = undefined
						this.currentSize = 0
						this.rebuildChunksFromRanges(directStorage, opened.committedRanges, totalSize)
					}
				})
				if (this.directStart !== start) return
			} catch (error: any) {
				if (this.directStart === start && !isAbortError(error)) this.fail(error)
				return
			} finally {
				if (this.directStart === start) this.cancelDirectStart()
			}
		}

		this.logger.i(M('i_start', this.data.url))
		this.logger.i(M('i_api', this.connectionClass.name,
			this.chunkStorageClass.name))
		this.currentMaxThreads = this.data.maxThreads!
		this.currentWarnings = 0
		this.startTime = performance.now()
		this.startSize = this.currentSize
		this.update({ state: 'downloading', error: null })

		if (!this.firstChunk) {
			const siteHanderResult = this.siteHandlerInvoker.invoke(this.data.url)
			const conn = this.initialConnection = this.createConnection(0, true)

			let connectionTimer: number | undefined
			if (S.connectionTimeout !== '') {
				connectionTimer = setTimeout(() => {
					if (conn.lastTransferTime !== undefined) return
					conn.abortWithError(new ReportedError(M.e_timeout,
						performance.now() - conn.startTime))
				}, S.connectionTimeout * 1000)
			} // initialConnection is not checked in pipeConnectionToChunk

			const info = (await conn.info)! // not undefined if !conn.error
			if (connectionTimer !== undefined) clearTimeout(connectionTimer)
			if (info && siteHanderResult)
				Object.assign(info, await siteHanderResult)

			if (conn.error) {
				if (!isAbortError(conn.error))
					this.fail(conn.error)
				else
					this.logger.i(M.i_initialConnectionAborted)
				return
			}
			this.logger.i(M('i_initialConnectionInfo', info.totalSize || '?',
				info.acceptRanges ? M.yes : M.no), info)

			// Check if the task is aborted
			if (this.initialConnection !== conn) return

			this.firstChunk = new Chunk(undefined, this.chunkStorage.writer(0))
			const { totalSize } = info
			this.lastChunk = new Chunk(this.firstChunk, new ChunkStorageWriter(undefined,
				totalSize !== undefined ? totalSize : Infinity))

			const newData: Partial<MultithreadedTaskData> = {
				totalSize, url: info.finalURL,
				canResume: info.acceptRanges && totalSize !== undefined,
			}
			if (info.substituteFilename)
				newData.substituteFilename = info.substituteFilename
			if (info.filenameMetadata) newData.filenameMetadata = info.filenameMetadata
			if (info.substituteFilename || info.finalURL !== this.data.url)
				Object.assign(newData, resolveFilename({ ...this.data, ...newData }))
			this.update(newData)

			this.setChunkConnection(this.firstChunk, conn)
			this.initialConnection = undefined

			// spawn preallocation, to prevent invalid state
			// (discontinuous file without persistenceData)
			this.persistChunks()
		}

		this.adjustThreads()
		this.lastFlushTime = performance.now()
		this.lastFlushInterval = this.lastFlushIntervalScaled = Infinity
		this.timer.start()
	}

	private persistChunks() {
		if (DownloadState.areChunksFinished(this.data.state) || this.data.finalizationReady) return
		if (!this.data.canResume) return
		void this.chunkStorage.persist(this.data.totalSize, false)
			.catch(error => this.fail(error))
	}

	private createConnection(position: number, isInitial: boolean) {
		this.logger.i(M('i_createConnection', position))
		const headers: Record<string, string> =
			position > 0 ? { Range: `bytes=${position}-`, } : {}
		let { url } = this.data
		try {
			const o = new URL(url)
			if (o.username || o.password) { // fetch does not support basic auth in URL
				headers['Authorization'] = 'Basic ' + btoa(unescape(encodeURIComponent(
					o.username + ":" + o.password)))
				o.username = o.password = ''
				url = o.href
			}
		} catch { }
		const connection = new this.connectionClass(
			new Request(url, {
				credentials: 'include',
				headers,
				referrer: this.data.referrer,
				cache: S.cacheMode || 'no-store',
			}), () => {
				void this.onConnectionComplete(connection).catch(error => {
					if (!this.removed && !isAbortError(error) && this.data.state === 'downloading') {
						this.failStorage(error)
					}
				})
			}, {
			expectedSize: this.data.totalSize !== undefined ?
				this.data.totalSize - position : undefined,
			requestSubstituteFilename: isInitial,
		})
		connection.info.then(() => {
			if (connection.lastTransferTime === undefined) return
			this.cachedConnectionTimes.push({
				start: connection.startTime,
				time: connection.lastTransferTime - connection.startTime,
			})
		})
		return connection
	}

	private setChunkConnection(chunk: Chunk, connection = this.createConnection(
		chunk.writer.startPosition + chunk.currentSize, false)) {
		this.connections.set(connection, chunk)
		if (this.getDirectStorage()) {
			connection.onDataAvailable = () => this.scheduleDirectPump()
			void connection.prepare()
			this.scheduleDirectPump()
		}
	}

	private checkConnectionTimeout(connection: Connection, checkNow: number) {
		if (this.getDirectStorage() && connection.isPaused) return
		const connected = connection.lastTransferTime !== undefined
		const timeout = connected ? S.transferTimeout : S.connectionTimeout
		if (timeout === '') return
		const elapsedTime = checkNow - (connected ?
			connection.lastTransferTime! : connection.startTime)
		if (elapsedTime > timeout * 1000)
			connection.abortWithError(new ReportedError(M.e_timeout, elapsedTime))
	}

	private updateDirectBackpressure(directStorage: DirectFileChunkStorage) {
		let totalConnBuffered = 0
		for (const conn of this.connections.keys()) {
			totalConnBuffered += conn.bufferedBytes
		}
		const totalBuffered = totalConnBuffered + this.directQueuedBytes
		const shouldPause =
			totalBuffered >= MultithreadedTask.MAX_DIRECT_TASK_BUFFERED_BYTES ||
			this.directWriteBudget(directStorage) <= 0
		for (const conn of this.connections.keys()) {
			const wasPaused = conn.isPaused
			conn.setPaused(shouldPause)
			if (wasPaused && !conn.isPaused && conn.lastTransferTime !== undefined) {
				conn.lastTransferTime = performance.now()
			}
		}
		return !shouldPause
	}

	private directWriteBudget(storage: DirectFileChunkStorage) {
		return Math.min(DIRECT_MAX_WRITE_FRAME_BYTES, DIRECT_MAX_INFLIGHT_BYTES - this.directQueuedBytes,
			storage.availableWriteBudget())
	}

	private queueDirectWrite(storage: DirectFileChunkStorage, chunk: Chunk, data: Uint8Array) {
		if (!data.byteLength) return Promise.resolve()
		this.directQueuedBytes += data.byteLength
		const write = chunk.writer.write(data).finally(() => {
			this.directQueuedBytes -= data.byteLength
			this.directWrites.delete(write)
			if (this.data.state === 'downloading') {
				this.updateDirectBackpressure(storage)
				this.scheduleDirectPump()
			}
		})
		this.directWrites.add(write)
		return write
	}

	private scheduleDirectPump() {
		if (!this.getDirectStorage()) return
		if (this.directPumpActive) {
			this.directPumpQueued = true
			return
		}
		this.runDirectPump()
	}

	private runDirectPump() {
		const directStorage = this.getDirectStorage()
		if (!directStorage || this.directPumpActive) return
		this.directPumpActive = true
		try {
			do {
				this.directPumpQueued = false
				if (this.data.state !== 'downloading') break

				this.updateDirectBackpressure(directStorage)

				const now = performance.now()
				let pumpedAny = false
				for (const connection of [...this.connections.keys()]) {
					if (this.data.state !== 'downloading') break
					const budget = this.directWriteBudget(directStorage)
					if (budget <= 0) break
					const receivedData = connection.read(budget)
					if (!receivedData || !receivedData.byteLength) continue

					const chunk = this.connections.get(connection)
					if (!chunk) continue
					pumpedAny = true
					connection.lastTransferTime = now

					let writtenData = receivedData
					if (receivedData.byteLength > chunk.remainingSize) {
						writtenData = receivedData.slice(0, chunk.remainingSize)
						connection.abort()
					}
					chunk.currentSize += writtenData.byteLength
					this.currentSize += writtenData.byteLength
					this.updatedChunks.add(chunk)
					void this.queueDirectWrite(directStorage, chunk, writtenData).catch(() => { })
				}

				if (this.updatedChunks.size) {
					const chunks = [...this.updatedChunks]
					this.updatedChunks.clear()
					this.syncProgress(this.getProgress(chunks))
				}
				const canRead = this.updateDirectBackpressure(directStorage)
				if (canRead) {
					for (const conn of this.connections.keys()) {
						void conn.prepare()
					}
				}
				if (pumpedAny && this.directWriteBudget(directStorage) > 0) {
					for (const conn of this.connections.keys()) {
						if (conn.bufferedBytes > 0) {
							this.directPumpQueued = true
							break
						}
					}
				}
			} while (this.directPumpQueued && this.data.state === 'downloading')
		} finally {
			this.directPumpActive = false
		}
	}

	private async pipeConnectionToChunk(connection: Connection, checkNow?: number) {
		const chunk = this.connections.get(connection)
		if (!chunk) return true

		const directStorage = this.getDirectStorage()
		const maxRead = directStorage ? this.directWriteBudget(directStorage) : undefined
		if (maxRead !== undefined && maxRead <= 0) {
			if (!this.directWrites.size) return true
			await Promise.race(this.directWrites)
			return false
		}
		const receivedData = connection.read(maxRead)
		if (!receivedData) return true // return true if there is no more data
		if (!receivedData.byteLength) { // length = 0: check timeout and return false
			if (checkNow === undefined) return false
			this.checkConnectionTimeout(connection, checkNow)
			return false
		}

		if (checkNow !== undefined) connection.lastTransferTime = checkNow

		let writtenData = receivedData
		if (receivedData.byteLength > chunk.remainingSize) {
			writtenData = receivedData.slice(0, chunk.remainingSize)
			connection.abort()
		}
		chunk.currentSize += writtenData.byteLength
		this.currentSize += writtenData.byteLength
		this.updatedChunks.add(chunk)
		await (directStorage ? this.queueDirectWrite(directStorage, chunk, writtenData) : chunk.writer.write(writtenData))
		return false
	}

	protected getProgress(chunks = [...this.getChunks()]) {
		const items: TaskProgressItems = {}
		for (const { currentSize, writer: { startPosition, writtenSize } } of chunks)
			items[startPosition] = { currentSize, writtenSize }
		const { currentSize, averageSpeed, currentWarnings } = this
		const currentThreads = this.connections.size
		return { items, currentSize, averageSpeed, currentWarnings, currentThreads }
	}

	private async onConnectionComplete(connection: Connection) {
		await connection.info // make sure reader is ready and inserted
		let { error } = connection
		if (error && connection !== this.initialConnection &&
			!isAbortError(error) && !Connection.isFatal(error)) {
			const MIN_ERROR_DELAY = 1000
			const time = performance.now() - connection.startTime
			if (time < MIN_ERROR_DELAY)
				await new Promise(r => setTimeout(r, MIN_ERROR_DELAY - time))
		}

		this.logger.i(M.i_connectionEnded, error)
		const chunk = this.connections.get(connection)
		if (!chunk) return

		if (!error) {
			connection.setPaused(false)
			try {
				do {
					// wait for stop event if prepare() returns void
					await (connection.prepare() || new Promise(setImmediate))
				} while (!await this.pipeConnectionToChunk(connection))
			} catch (pipeError: any) {
				if (!error && !isAbortError(pipeError)) error = pipeError
			}
		}
		// must flush before connection is deleted
		try {
			await this.flushBeforeRemove.sync(() => chunk.writer.flush())
		} catch (flushError: any) {
			if (!error && !isAbortError(flushError)) error = flushError
		}
		this.persistChunks()

		if (!this.connections.get(connection)) return
		// no connection rebinding; assert(connection <=> chunk)
		if (!error && chunk.remainingSize > 0 && chunk.totalSize < Infinity)
			error = new ReportedError(M.e_threadStopped)
		this.syncProgress(this.getProgress([chunk]))
		this.connections.delete(connection) // already aborted

		if (error && !isAbortError(error)) {
			if (!this.data.canResume || Connection.isFatal(error))
				return this.fail(error)
			if (this.data.maxRetries !== '' &&
				this.currentWarnings >= this.data.maxRetries!)
				return this.fail(error)
			++this.currentWarnings

			const e = ReportedError.convert(error, M.e_unknownError)
			this.logger.w(e.fullMessage, e.detail)
		}

		this.adjustThreads()
	}

	private adjustThreads() {
		assert(this.data.state == 'downloading' && this.firstChunk && this.lastChunk)
		if (this.currentMaxThreads > this.connections.size)
			this.addThreads()
		if (!this.connections.size) void this.saveFile()
	}

	private addThreads() {
		if (!this.data.canResume) return
		let quota = this.currentMaxThreads - this.connections.size
		if (quota <= 0) return

		// first fill all the gaps
		const gaps = [] as { size: number, chunk: Chunk }[]
		const progressingChunks = new Set(this.connections.values())
		for (const chunk of this.getChunks())
			if (!progressingChunks.has(chunk) && chunk.remainingSize)
				gaps.push({ size: chunk.remainingSize, chunk })
		for (let i = 0; i < gaps.length && quota; i++)
			this.setChunkConnection(gaps[i].chunk), quota--
		if (quota <= 0) return

		// then divide existing chunks
		const divisibles = [...this.connections.values()].map(chunk =>
			({ size: chunk.remainingSize, chunk, count: 0 })).filter(v => v.size)
		if (!divisibles.length) return
		divisibles.sort((v0, v1) => v1.size - v0.size)

		const totalSize = divisibles.map(v => v.size).reduce((v0, v1) => v0 + v1)
		// (quota + gaps.length) is the number of the divided spaces
		// try to evenly distribute totalSize
		const invertSpaceSize = (quota + divisibles.length) / totalSize
		for (const divisible of divisibles) {
			divisible.count = Math.floor(divisible.size * invertSpaceSize - 1)
			quota -= divisible.count
		}

		// adjust the floored numbers to keep the sum.
		for (let i = divisibles.length; i-- > 0 && quota > 0;)
			++divisibles[i].count, --quota

		let minChunkSize = this.data.minChunkSize * 1024
		if (S.dynamicMinChunkSize) {
			minChunkSize = Math.max(minChunkSize, (this.averageSpeed || 0) *
				(this.cachedConnectionTimes.average() / 1000))
		}
		for (const divisible of divisibles) {
			// avoid too small chunks
			let spaceSize
			do {
				spaceSize = Math.floor(divisible.size / (divisible.count + 1))
				if (spaceSize > 0 && spaceSize >= minChunkSize) break
				divisible.count--
			} while (divisible.count > 0)
			let { chunk } = divisible
			let position = chunk.currentPosition
			for (let i = 0; i < divisible.count; i++) {
				position += spaceSize
				chunk = new Chunk(chunk, this.chunkStorage.writer(position))
				this.setChunkConnection(chunk)
			}
		}
	}

	async saveFile() {
		if (this.finalization) return this.finalization
		const operation = this.finalizeFile()
		this.finalization = operation
		try { await operation }
		finally { if (this.finalization === operation) this.finalization = undefined }
	}

	private async finalizeFile() {
		this.startTime = undefined
		assert(!this.connections.size)
		await this.flushBeforeRemove.sync(() => { })
		if (this.removed || (this.data.state !== 'downloading' &&
			!(this.data.finalizationReady && DownloadState.canStart(this.data.state)))) return
		this.timer.stop()
		this.logger.i(M.i_save)
		this.update({ state: 'saving', error: null })
		MultithreadedTask.startQueuedTasksTimer.startOnce()
		try {
			const directStorage = this.getDirectStorage()
			if (directStorage) {
				if (!this.data.finalizationReady) {
					await directStorage.persist(this.currentSize, true)
					await this.verifyChecksum()
					if (this.removed) return
					await this.commitUpdate({ finalizationReady: true, totalSize: this.currentSize })
				}
				if (this.removed) return
				const finalized = await this.finalizeDirectFile(directStorage, this.currentSize)
				if (this.removed) return
				this.logger.i(M.i_completed, finalized.completedFilePath)
				await this.commitUpdate({
					completedFilePath: finalized.completedFilePath,
					filename: finalized.finalRelativePath,
					state: 'completed',
					completedDate: new Date(),
					contentAvailable: false,
					finalizationReady: false,
				})
				await directStorage.acknowledgePublication().catch(() => { })
				return
			}

			if (!this.data.finalizationReady) {
				await this.chunkStorage.persist(this.currentSize, true)
				await this.verifyChecksum()
				if (this.removed) return
				this.update({ finalizationReady: true, totalSize: this.currentSize })
			} else await this.verifyChecksum()
			if (this.removed) return
			const file = await this.chunkStorage.getFile()
			if (this.removed) return
			const blobURL = URL.createObjectURL(file)
			let downloadId: number
			try {
				const saveAs = {
					systemDefault: undefined, downloadFolder: false, alwaysAsk: true,
				}[S.saveFileTo]
				downloadId = await this.exportFile(blobURL, saveAs)
			} finally {
				this.activeBrowserDownloadId = undefined
				URL.revokeObjectURL(blobURL)
			}
			if (this.removed) return
			this.logger.i(M.i_completed, downloadId)
			this.update({
				fileAccessId: downloadId, state: 'completed', completedDate: new Date(),
				contentAvailable: !!S.keepCompletedTasksContent,
				finalizationReady: !!S.keepCompletedTasksContent,
			})
			if (!S.keepCompletedTasksContent) this.chunkStorage.reset()
		} catch (error: any) {
			if (!this.removed && !isAbortError(error)) this.fail(error)
		}
	}

	private async finalizeDirectFile(directStorage: DirectFileChunkStorage, totalSize: number) {
		let candidate = this.data.filename || `download-${this.id}`
		const original = this.data.originalFilename || candidate
		let fallbackUsed = false
		const meaningfulBase = candidate.split('/').pop()!.replace(/\.[^.]*$/, '')
		if (!hasMeaningfulFilename(meaningfulBase)) {
			candidate = fallbackFilename(candidate, this.id, platformOS, this.data.filenameMetadata?.fallbackName)
			fallbackUsed = true
			this.logger.w(M.i_filenameFallback)
		}
		const attempted = new Set<string>()
		while (!attempted.has(candidate) && attempted.size < 3) {
			attempted.add(candidate)
			this.update({ filename: candidate })
			try {
				return await directStorage.finalizeToDisk({
					relativeTargetPath: candidate,
					expectedTotalSize: totalSize,
					checksum: this.data.checksum || undefined,
				})
			} catch (error: any) {
				if (this.removed || isAbortError(error)) throw error
				if (!isNativeHostError(error, 'FILENAME_INVALID') && !isFilenameRejection(error)) {
					throw error
				}
				const diagnostic = {
					stage: 'final-export', backend: `direct-disk/${platformOS}`,
					source: this.data.filenameMetadata?.source || 'template',
					encoding: this.data.filenameMetadata?.encoding || 'unicode',
					original: filenameDiagnostic(this.data.filenameMetadata?.name || original),
					rejected: filenameDiagnostic(candidate), attempt: attempted.size,
				}
				const repaired = sanitizeFilenamePath(original, platformOS)
				const useRepair = !fallbackUsed && !attempted.has(repaired)
				if (fallbackUsed || attempted.size >= 3)
					throw new ReportedError(M.e_filenameRejected, JSON.stringify(diagnostic))
				let next = repaired
				if (!useRepair) {
					next = fallbackFilename(candidate, this.id, platformOS, this.data.filenameMetadata?.fallbackName)
					if (attempted.has(next)) next = fallbackFilename(candidate, this.id, platformOS)
					fallbackUsed = true
				}
				if (attempted.has(next))
					throw new ReportedError(M.e_filenameRejected, JSON.stringify(diagnostic))
				this.logger.w(useRepair ? M.i_filenameRepair : M.i_filenameFallback,
					{ ...diagnostic, repair: filenameDiagnostic(next) })
				candidate = next
			}
		}
		throw new ReportedError(M.e_filenameRejected)
	}

	private async exportFile(blobURL: string, saveAs?: boolean) {
		let candidate = this.data.filename || `download-${this.id}`
		const original = this.data.originalFilename || candidate
		let fallbackUsed = false
		const meaningfulBase = candidate.split('/').pop()!.replace(/\.[^.]*$/, '')
		if (!hasMeaningfulFilename(meaningfulBase)) {
			candidate = fallbackFilename(candidate, this.id, platformOS, this.data.filenameMetadata?.fallbackName)
			fallbackUsed = true
			this.logger.w(M.i_filenameFallback)
		}
		const attempted = new Set<string>()
		while (!attempted.has(candidate) && attempted.size < 3) {
			attempted.add(candidate)
			this.update({ filename: candidate })
			try {
				const id = (await browser.downloads.download({ url: blobURL,
					filename: candidate, saveAs, conflictAction: 'uniquify' }))!
				if (this.removed) { void browser.downloads.cancel(id); throw abortError() }
				this.activeBrowserDownloadId = id
				try { await browserDownloadResult(id) }
				finally { this.activeBrowserDownloadId = undefined }
				return id
			} catch (error: any) {
				if (this.removed || isAbortError(error)) throw error
				if (!isFilenameRejection(error)) {
					// Raw browser errors can contain URLs or credentials; do not log them.
					throw new ReportedError(M.e_saveRetained)
				}
				const diagnostic = {
					stage: 'final-export', backend: `firefox-downloads/${platformOS}`,
					source: this.data.filenameMetadata?.source || 'template',
					encoding: this.data.filenameMetadata?.encoding || 'unicode',
					original: filenameDiagnostic(this.data.filenameMetadata?.name || original),
					rejected: filenameDiagnostic(candidate), attempt: attempted.size,
				}
				const repaired = sanitizeFilenamePath(original, platformOS)
				const useRepair = !fallbackUsed && !attempted.has(repaired)
				if (fallbackUsed || attempted.size >= 3)
					throw new ReportedError(M.e_filenameRejected, JSON.stringify(diagnostic))
				let next = repaired
				if (!useRepair) {
					next = fallbackFilename(candidate, this.id, platformOS, this.data.filenameMetadata?.fallbackName)
					if (attempted.has(next)) next = fallbackFilename(candidate, this.id, platformOS)
					fallbackUsed = true
				}
				if (attempted.has(next))
					throw new ReportedError(M.e_filenameRejected, JSON.stringify(diagnostic))
				this.logger.w(useRepair ? M.i_filenameRepair : M.i_filenameFallback,
					{ ...diagnostic, repair: filenameDiagnostic(next) })
				candidate = next
			}
		}
		throw new ReportedError(M.e_filenameRejected)
	}

	async getChecksum(length: number) {
		const directStorage = this.getDirectStorage()
		if (directStorage) {
			const res = await directStorage.verifyHostChecksum(undefined, this.currentSize, length)
			return res.hex
		}
		const hash = new (length === 64 ? Sha256 : Sha1)
		const sentry = this.checksumSentry = {}
		for await (const v of this.chunkStorage.readSlices(this.currentSize)) {
			if (this.checksumSentry !== sentry) throw abortError()
			hash.process(new Uint8Array(v))
		}
		hash.finish()
		return [...hash.result!].map(v => v.toString(16).padStart(2, '0')).join('')
	}

	private async verifyChecksum() {
		const { checksum } = this.data
		if (!checksum) return
		const result = await this.getChecksum(checksum.length)
		this.logger.i(M('i_checksum', result, checksum))
		if (result.toLowerCase() !== checksum.toLowerCase())
			throw new ReportedError(M.e_checksumError)
	}

	private readonly flushBeforeRemove = new CriticalSection()

	private cancelDirectStart() {
		this.directStart = undefined
		MultithreadedTask.startingDirectTasks.delete(this)
	}

	private removeAllConnections(resetStorage = true) {
		if (this.initialConnection) {
			this.initialConnection.abort()
			this.initialConnection = undefined
		}
		for (const connection of this.connections.keys()) connection.abort()
		this.siteHandlerInvoker.abortLast()
		this.checksumSentry = {}
		this.cachedConnectionTimes.clear()

		if (this.firstChunk && this.data.state !== 'completed' &&
			!this.data.finalizationReady && (!this.lastChunk || !this.data.canResume)) {
			this.currentSize -= this.firstChunk.currentSize
			this.firstChunk = undefined
			this.lastChunk = undefined
			if (resetStorage) {
				const storage = this.chunkStorage
				if (storage instanceof DirectFileChunkStorage) {
					void this.flushBeforeRemove.sync(() => storage.reset()).catch(() => { })
				} else storage.reset()
			}
			// no need to flush after reset
			this.syncProgress({ reset: true, ...this.getProgress() })
		} else {
			const firstChunkSentry = this.firstChunk
			// (async) flush all active chunks; syncProgress
			const chunks = [...this.connections.values()]
			this.flushBeforeRemove.sync(() => Promise.all(
				chunks.map(chunk => chunk.writer.flush())
			)).then(() => {
				if (firstChunkSentry !== this.firstChunk) return
				this.syncProgress(this.getProgress(chunks))
			}, () => { })
		}

		this.connections.clear()
		this.timer.stop()
		this.startTime = undefined
	}

	editData(data: Partial<MultithreadedTaskData>) {
		if (!this.legacyMigrationInProgress) super.editData(data)
	}

	pause() {
		if (this.legacyMigrationInProgress || (!this.directStart && !DownloadState.canPause(this.data.state))) return
		this.cancelDirectStart()
		this.logger.i(M.i_pause)
		this.update({ state: "paused" })
		MultithreadedTask.startQueuedTasksTimer.startOnce()
		this.removeAllConnections()
		const directStorage = this.getDirectStorage()
		if (directStorage) {
			void this.flushBeforeRemove.sync(async () => {
				if (!this.removed && this.data.canResume) {
					await directStorage.persist(this.data.totalSize, false)
				}
				await directStorage.abortTransfer()
			}).catch(error => {
				if (!this.removed) this.fail(error)
			})
		} else {
			this.persistChunks()
		}
	}

	reset() {
		if (this.data.state === 'saving' || this.legacyMigrationInProgress) return
		this.logger.i(M.i_reset)
		this.cancelDirectStart()
		this.update({ state: "paused", fileAccessId: null, completedFilePath: undefined,
			destination: undefined, totalSize: undefined,
			finalizationReady: false, contentAvailable: false, error: null })
		this.lastChunk = undefined
		MultithreadedTask.startQueuedTasksTimer.startOnce()
		this.currentSize = this.firstChunk ? this.firstChunk.currentSize : 0
		const directStorage = this.getDirectStorage()
		this.removeAllConnections(!directStorage)
		if (directStorage) {
			void this.flushBeforeRemove.sync(async () => {
				await directStorage.reset()
				directStorage.setDestination(undefined)
			}).catch(() => { })
		}
	}

	remove() {
		this.removed = true
		this.cancelDirectStart()
		if (this.activeBrowserDownloadId !== undefined) {
			cancelBrowserDownloadResult(this.activeBrowserDownloadId)
			void browser.downloads.cancel(this.activeBrowserDownloadId)
		}
		const wasCompleted = this.data.state === 'completed'
		if (this.data.state === 'downloading')
			this.update({ state: "paused" })
		this.removeAllConnections(false)
		if (this.chunkStorage as ChunkStorage | undefined) {
			const directStorage = this.getDirectStorage()
			if (directStorage) {
				if (!wasCompleted) {
					void this.flushBeforeRemove.sync(() => directStorage.delete()).catch(() => { })
				}
			} else {
				this.chunkStorage.delete()
			}
		}
		if (this.data.fileAccessId != undefined && S.cascadeBuiltinTask)
			void removeBrowserDownload(this.data.fileAccessId)
		super.remove()
		MultithreadedTask.startQueuedTasksTimer.startOnce()
	}

	fail(error: Error) {
		if (this.data.state === 'failed') return
		this.cancelDirectStart()
		const e = ReportedError.convert(error, M.e_unknownError)
		this.logger.e(e.fullMessage, e.detail)
		this.update({ state: "failed", error: error.message })
		MultithreadedTask.startQueuedTasksTimer.startOnce()
		this.removeAllConnections()
		const directStorage = this.getDirectStorage()
		if (directStorage) {
			void this.flushBeforeRemove.sync(() => directStorage.abortTransfer()).catch(() => { })
		}
	}

	failStorage(error: Error) {
		if (this.removed || this.data.state === 'paused' || this.data.state === 'completed' || this.data.state === 'failed') {
			return
		}
		const directStorage = this.getDirectStorage()
		if (directStorage) {
			const committed = directStorage.getCommittedRanges()
			const committedTotal = committed.reduce((acc, [, len]) => acc + len, 0)
			if (committedTotal > 0 || committed.length > 0) {
				this.currentSize = committedTotal
			} else {
				for (const chunk of this.getChunks()) {
					this.currentSize += chunk.writer.writtenSize - chunk.currentSize
					chunk.currentSize = chunk.writer.writtenSize
				}
			}
		} else {
			for (const chunk of this.getChunks()) {
				this.currentSize += chunk.writer.writtenSize - chunk.currentSize
				chunk.currentSize = chunk.writer.writtenSize
			}
		}
		this.syncProgress({ reset: true, ...this.getProgress() })
		this.fail(error)
	}

	async migrateToDirectStorage() {
		if (this.removed || this.legacyMigrationInProgress ||
			this.data.state === 'completed' || this.data.state === 'saving') {
			return { ok: false as const, error: 'Task cannot be migrated in its current state.' }
		}
		if (this.getDirectStorage()) return { ok: true as const }
		const legacyAPI = this.data.legacyStorageAPI || this.data.storageAPI
		if (legacyAPI !== 'SegmentedFile' && legacyAPI !== 'MutableFile') {
			return { ok: false as const, error: `Unsupported legacy storage backend: ${String(legacyAPI)}` }
		}
		const { finalizationReady, totalSize, checksum } = this.data
		if (!finalizationReady && (!this.data.canResume || totalSize === undefined)) {
			return { ok: false as const, error: 'The legacy task has no resumable checkpoint. Restart on Direct Storage to download it again.' }
		}

		this.legacyMigrationInProgress = true
		const legacyStorage = this.chunkStorage
		let staged: DirectFileChunkStorage | undefined
		try {
			this.removeAllConnections(false)
			await this.flushBeforeRemove.sync(() => { })
			const res = await streamLegacyTaskToDirectStorage({
				taskId: this.id, legacyStorage, storageAPI: legacyAPI, totalSize, finalizationReady, checksum,
			})
			staged = res.directStorage
			if (this.removed) throw new Error('Task was removed during migration.')
			await this.commitUpdate({
				storageAPI: 'DirectFile',
				destination: res.destination,
				totalSize: res.totalSize,
				state: 'paused',
				legacyTransitionState: 'migrated',
				legacyStagedBytes: undefined,
				error: null,
			})
			if (this.removed) throw new Error('Task was removed during migration.')
			res.directStorage.onError.listen(error => this.failStorage(error))
			this.chunkStorageClass = DirectFileChunkStorage
			this.chunkStorage = res.directStorage
			staged = undefined
			try { await legacyStorage.delete() } catch (error) { console.error(error) }

			if (finalizationReady) {
				this.currentSize = res.totalSize
				await this.saveFile()
				if ((this.data.state as string) !== 'completed') {
					return { ok: false as const, error: this.data.error || 'The migrated task could not be published.' }
				}
			} else {
				this.firstChunk = undefined
				this.lastChunk = undefined
				this.currentSize = 0
				this.rebuildChunksFromRanges(res.directStorage, res.committedRanges, res.totalSize)
				this.syncProgress({ reset: true, ...this.getProgress() })
			}
			return { ok: true as const }
		} catch (error: any) {
			if (staged) await staged.reset().catch(() => { })
			const message = error instanceof Error ? error.message : String(error)
			if (!this.removed) this.update({ error: message })
			return { ok: false as const, error: message }
		} finally {
			this.legacyMigrationInProgress = false
		}
	}

	async restartOnDirectStorage() {
		if (this.removed || this.legacyMigrationInProgress || this.getDirectStorage() ||
			this.data.state === 'completed' || this.data.state === 'saving') {
			return { ok: false as const, error: 'Task cannot be restarted in its current state.' }
		}
		this.legacyMigrationInProgress = true
		const oldStorage = this.chunkStorage
		try {
			this.removeAllConnections(false)
			await this.flushBeforeRemove.sync(() => { })
			const directStorage = new DirectFileChunkStorage(this.id)
			directStorage.onError.listen(error => this.failStorage(error))
			await directStorage.init(false)
			if (this.removed) throw new Error('Task was removed during restart.')
			await this.commitUpdate({
				storageAPI: 'DirectFile',
				destination: undefined,
				completedFilePath: undefined,
				fileAccessId: null,
				totalSize: undefined,
				finalizationReady: false,
				contentAvailable: false,
				legacyTransitionState: 'migrated',
				legacyStagedBytes: undefined,
				state: 'paused',
				error: null,
			})
			if (this.removed) throw new Error('Task was removed during restart.')
			this.chunkStorageClass = DirectFileChunkStorage
			this.chunkStorage = directStorage
			this.firstChunk = undefined
			this.lastChunk = undefined
			this.currentSize = 0
			try { await oldStorage.delete() } catch (error) { console.error(error) }
			this.syncProgress({ reset: true, ...this.getProgress() })
		} catch (error: any) {
			const message = error instanceof Error ? error.message : String(error)
			if (!this.removed) this.update({ error: message })
			return { ok: false as const, error: message }
		} finally {
			this.legacyMigrationInProgress = false
		}
		void this.start()
		return { ok: true as const }
	}

	async finishLegacyExport() {
		if (this.removed || this.legacyMigrationInProgress || this.getDirectStorage() || !this.data.finalizationReady || this.data.state === 'completed') {
			return { ok: false as const, error: 'Task is not eligible for legacy export completion.' }
		}
		if (this.data.state === 'failed') {
			this.update({ state: 'paused', error: null })
		}
		await this.saveFile()
		if ((this.data.state as string) === 'completed') {
			this.update({ legacyTransitionState: 'migrated', legacyStagedBytes: undefined })
			return { ok: true as const }
		}
		return { ok: false as const, error: this.data.error || 'Legacy export failed.' }
	}
}
Task.registerType(MultithreadedTask)

class Chunk {
	constructor(
		public prev: Chunk | undefined,
		readonly writer: ChunkStorageWriter,
	) {
		if (prev) {
			this.next = prev.next
			prev.next = this
			assert(writer.startPosition > prev.writer.startPosition)
			assert(!this.next ||
				writer.startPosition <= this.next.writer.startPosition)
		} else {
			assert(writer.startPosition === 0)
		}
		this.currentSize = this.writer.writtenSize
	}

	next?: Chunk
	currentSize: number

	get totalSize() {
		return this.next!.writer.startPosition -
			this.writer.startPosition // Infinity if unknown
	}
	get remainingSize() { return this.totalSize - this.currentSize }
	get currentPosition() { return this.writer.startPosition + this.currentSize }
}
