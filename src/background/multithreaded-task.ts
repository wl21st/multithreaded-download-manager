import {
	DownloadState, MultithreadedTaskData, TaskProgressItems
} from "../common/task-data.js";
import { ChunkStorage, ChunkStorageClass, ChunkStorageWriter } from "./chunk-storage.js";
import { DirectFileChunkStorage } from "./direct-chunk-storage.js";
import { DirectWritePump } from "./direct-write-pump.js";
import { Connection, ConnectionClass, StreamFilterConnection } from "./connection.js";
import { Task } from "./task.js";
import { assert, ReportedError, isAbortError, abortError } from "../util/error.js";
import { setImmediate } from "../util/set-immediate.js"
import { Timer, CriticalSection } from "../util/promise.js";
import { cancelBrowserDownloadResult } from "./browser-download.js";
import { removeBrowserDownload } from "../common/common.js";
import { M } from "../util/webext/i18n.js";
import {
	computeStorageChecksum,
	exportFileWithFallback,
	FilenameFallbackContext,
	finalizeDirectFileWithFallback,
	verifyTaskChecksum,
} from "./finalization-helpers.js";
import {
	finishLegacyTaskExport,
	LegacyMigrationHost,
	measureSegmentedLegacyBytes,
	migrateTaskToDirectStorage,
	restartTaskOnDirectStorage,
} from "./legacy-migration.js";
import { resolveFilename, platformOS } from "./filename-template.js";
import { NETWORK_OPTIONS_KEYS } from "../common/settings.js";
import { extractHostnameFromUrl } from "../common/queue-limits.js";
import { QueueReservation, QueueStartIntent } from "./queue-scheduler.js";
import { TaskQueueCoordinator } from "./task-queue-coordinator.js";
import { S } from "./settings.js";
import { SiteHandlerInvoker } from "./site-handler.js";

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
	private activeLease?: QueueReservation
	private activeStartPromise?: Promise<void>
	private pendingSaveWaiters: (() => void)[] = []
	private legacyMigrationInProgress = false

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
	private readonly directWritePump = new DirectWritePump<Chunk>({
		connections: this.connections,
		updatedChunks: this.updatedChunks,
		isDownloading: () => this.data.state === 'downloading',
		getDirectStorage: () => this.getDirectStorage(),
		onBytesWritten: (bytes) => { this.currentSize += bytes },
		syncProgressForChunks: (chunks) => this.syncProgress(this.getProgress(chunks)),
	})

	private readonly timer = new Timer(async () => {
		if (this.data.state !== 'downloading') return
		const tickLease = this.activeLease
		const connections = [...this.connections.keys()]
		for (const connection of connections)
			connection.prepare()

		// delay of prepare() is estimated to be 2 * setImmediate
		await new Promise<void>(setImmediate)
		await new Promise<void>(setImmediate)

		if (this.data.state !== 'downloading' || this.activeLease !== tickLease) return
		const now = performance.now()
		const directStorage = this.getDirectStorage()
		if (directStorage) {
			for (const conn of connections) {
				this.checkConnectionTimeout(conn, now)
			}
			this.directWritePump.schedule()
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

	private static readonly queue = new TaskQueueCoordinator<MultithreadedTask>({
		resolveTask: (taskId) => {
			const task = Task.get(taskId)
			return task instanceof MultithreadedTask ? task : undefined
		},
		setQueuedState: (task, queueOrder) => {
			task.update({ state: 'queued', queueOrder })
		},
	})

	static onTasksRestored() {
		this.queue.onTasksRestored()
	}

	static readonly initialization = Task.initialization.then(() => {
		MultithreadedTask.onTasksRestored()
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

	private pendingInitIntent?: QueueStartIntent
	private pendingInitError?: Error

	async init(isLoaded: boolean) {
		this.pendingInitIntent = undefined
		this.pendingInitError = undefined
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

		if (DownloadState.isProgressing(this.data.state) && !blockAutoStartForLegacy) {
			if (initError) {
				Object.assign(this.data, { state: 'paused', queueOrder: undefined })
			} else {
				const intent: QueueStartIntent = this.data.finalizationReady ? 'save' : 'download'
				Object.assign(this.data, { state: 'queued' })
				if (MultithreadedTask.queue.isRestoring()) {
					MultithreadedTask.queue.recordRestored(
						this,
						intent,
						typeof this.data.queueOrder === 'number' &&
							Number.isSafeInteger(this.data.queueOrder) && this.data.queueOrder > 0
							? this.data.queueOrder
							: undefined,
					)
				} else {
					this.pendingInitIntent = intent
				}
			}
		}

		if (initError && !blockAutoStartForLegacy) {
			this.pendingInitError = initError
		}
	}

	onAddedToList(isLoaded: boolean) {
		const intent = this.pendingInitIntent
		const initError = this.pendingInitError
		this.pendingInitIntent = undefined
		this.pendingInitError = undefined

		if (intent && !this.removed && !this.activeLease && !MultithreadedTask.queue.isRestoring()) {
			if (isLoaded && typeof this.data.queueOrder === 'number' &&
				Number.isSafeInteger(this.data.queueOrder) && this.data.queueOrder > 0) {
				MultithreadedTask.queue.enqueueWithOrder(this, intent, this.data.queueOrder)
			} else {
				this.enqueueInScheduler(intent, false)
			}
		}
		if (!isLoaded) this.update({}) // persist
		if (initError) setImmediate(() => this.fail(initError))
	}

	private * getChunks() {
		// [firstChunk, lastChunk)
		// [] if !firstChunk && !lastChunk
		for (let chunk = this.firstChunk;
			chunk !== this.lastChunk; chunk = chunk!.next)
			yield chunk!
	}

	isRemoved(): boolean {
		return this.removed
	}

	getSubmittedHost(): string | undefined {
		return extractHostnameFromUrl(this.data.submittedUrl ?? this.data.url)
	}

	private resolvePendingSaveWaiters() {
		while (this.pendingSaveWaiters.length) {
			this.pendingSaveWaiters.shift()!()
		}
	}

	private waitForPendingSave(): Promise<void> {
		if (this.finalization) return this.finalization
		return new Promise<void>(resolve => {
			this.pendingSaveWaiters.push(resolve)
		})
	}

	private releaseLease(lease: QueueReservation | undefined) {
		if (!lease) return
		if (this.activeLease === lease) {
			this.activeLease = undefined
		}
		MultithreadedTask.queue.release(this.id, lease.token)
	}

	private releaseLeaseAfterCleanup(lease: QueueReservation | undefined, cleanup?: Promise<unknown>) {
		if (!lease) return
		const settle = cleanup
			? cleanup.then(() => { }, () => { })
			: this.flushBeforeRemove.sync(() => { }).then(() => { }, () => { })
		void settle.finally(() => {
			this.releaseLease(lease)
		})
	}

	private enqueueInScheduler(intent: QueueStartIntent, persistQueuedState: boolean) {
		if (this.removed || this.activeLease) return
		const queueOrder = MultithreadedTask.queue.enqueueNext(this, intent)
		if (queueOrder === undefined) return
		if (!this.removed && !this.activeLease && MultithreadedTask.queue.isQueued(this.id)) {
			this.logger.i(M.i_queue)
			if (persistQueuedState) {
				this.update({ state: 'queued', error: null, queueOrder })
			} else {
				Object.assign(this.data, { state: 'queued', queueOrder })
			}
		}
	}

	dispatchScheduledAttempt(intent: QueueStartIntent, reservation: QueueReservation) {
		if (this.removed || this.activeLease) {
			MultithreadedTask.queue.release(this.id, reservation.token)
			return
		}
		this.activeLease = reservation
		if (intent === 'save') {
			void this.runFinalization(reservation)
			return
		}
		const op = this.runTransferAttempt(reservation).catch(error => {
			if (!this.removed && this.activeLease === reservation) this.fail(error)
		})
		this.activeStartPromise = op
		void op.finally(() => {
			if (this.activeStartPromise === op) {
				this.activeStartPromise = undefined
			}
		})
	}

	async start() {
		if (this.removed || this.directStart || this.legacyMigrationInProgress || !DownloadState.canStart(this.data.state)) {
			if (this.activeLease) return this.finalization ?? this.activeStartPromise
			return
		}
		if (this.activeLease) {
			return this.finalization ?? this.activeStartPromise
		}
		if (this.data.legacyTransitionState === 'pending') {
			this.fail(new ReportedError(
				M.e_legacyTransitionRequired ||
				'Legacy browser-staged download requires Migrate to Direct Storage, Restart on Direct Storage, or Finish Legacy Export.'
			))
			return
		}
		const intent: QueueStartIntent = this.data.finalizationReady ? 'save' : 'download'
		this.enqueueInScheduler(intent, true)
		if (this.activeLease) {
			return this.finalization ?? this.activeStartPromise
		}
	}

	private async runTransferAttempt(lease: QueueReservation) {
		if (this.removed || this.activeLease !== lease) return
		if (this.data.finalizationReady) {
			return this.runFinalization(lease)
		}

		this.logger.i(M('i_start', this.data.url))
		this.logger.i(M('i_api', this.connectionClass.name,
			this.chunkStorageClass.name))
		this.update({ state: 'downloading', error: null })

		const directStorage = this.getDirectStorage()
		if (directStorage) {
			const start = this.directStart = {}
			try {
				await this.flushBeforeRemove.sync(async () => {
					if (this.directStart !== start || this.activeLease !== lease) return
					const totalSize = this.data.totalSize
					const isResume = Boolean(this.data.destination && this.data.canResume && totalSize !== undefined)
					const opened = await directStorage.openForTransfer({ isResume, expectedTotalSize: totalSize })
					if (this.directStart !== start || this.activeLease !== lease) return
					this.update({ destination: opened.destination })
					if (isResume && totalSize !== undefined) {
						this.firstChunk = undefined
						this.lastChunk = undefined
						this.currentSize = 0
						this.rebuildChunksFromRanges(directStorage, opened.committedRanges, totalSize)
					}
				})
				if (this.directStart !== start || this.activeLease !== lease || this.removed) return
			} finally {
				if (this.directStart === start) this.cancelDirectStart()
			}
		}

		if (this.removed || this.activeLease !== lease) return
		this.currentMaxThreads = this.data.maxThreads!
		this.currentWarnings = 0
		this.startTime = performance.now()
		this.startSize = this.currentSize

		let initialConnection: Connection | undefined
		if (!this.firstChunk) {
			const siteHandlerResult = this.siteHandlerInvoker.invoke(this.data.url)?.catch(error => {
				if (!this.removed && this.activeLease === lease) this.fail(error)
			})
			const conn = this.initialConnection = this.createConnection(0, true, lease)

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
			if (this.activeLease !== lease || this.initialConnection !== conn || this.removed) return
			if (conn.error) throw conn.error
			if (siteHandlerResult)
				Object.assign(info, await siteHandlerResult)
			if (this.activeLease !== lease || this.initialConnection !== conn) return

			this.logger.i(M('i_initialConnectionInfo', info.totalSize || '?',
				info.acceptRanges ? M.yes : M.no), info)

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

			initialConnection = conn
			this.initialConnection = undefined

			// spawn preallocation, to prevent invalid state
			// (discontinuous file without persistenceData)
			this.persistChunks()
		}

		this.adjustThreads(initialConnection)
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

	private createConnection(position: number, isInitial: boolean, lease = this.activeLease, endExclusive = this.data.totalSize) {
		this.logger.i(M('i_createConnection', position))
		const totalSize = this.data.totalSize
		const expectedRange = endExclusive !== undefined && totalSize !== undefined && (position > 0 || endExclusive < totalSize)
			? { start: position, end: endExclusive - 1, totalSize } : undefined
		const headers: Record<string, string> = expectedRange
			? { Range: `bytes=${expectedRange.start}-${expectedRange.end}` } : {}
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
				void this.onConnectionComplete(connection, lease).catch(error => {
					if (!this.removed && this.activeLease === lease && !isAbortError(error) && this.data.state === 'downloading') {
						this.failStorage(error)
					}
				})
			}, {
			expectedSize: totalSize,
			expectedRange,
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
		chunk.currentPosition, false, this.activeLease, chunk.next!.writer.startPosition)) {
		this.connections.set(connection, chunk)
		if (this.getDirectStorage()) {
			connection.onDataAvailable = () => this.directWritePump.schedule()
			void connection.prepare()
			this.directWritePump.schedule()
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

	private async pipeConnectionToChunk(connection: Connection, checkNow?: number) {
		const chunk = this.connections.get(connection)
		if (!chunk) return true

		const directStorage = this.getDirectStorage()
		const maxRead = directStorage ? this.directWritePump.getWriteBudget(directStorage) : undefined
		if (maxRead !== undefined && maxRead <= 0) {
			return !(await this.directWritePump.waitForAnyWrite())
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
		}
		if (!connection.isDone && writtenData.byteLength === chunk.remainingSize) connection.abort()
		chunk.currentSize += writtenData.byteLength
		this.currentSize += writtenData.byteLength
		this.updatedChunks.add(chunk)
		await (directStorage ? this.directWritePump.queueWrite(chunk, writtenData) : chunk.writer.write(writtenData))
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

	private async onConnectionComplete(connection: Connection, lease = this.activeLease) {
		await connection.info // make sure reader is ready and inserted
		if (this.activeLease !== lease) return
		let { error } = connection
		if (error && connection !== this.initialConnection &&
			!isAbortError(error) && !Connection.isFatal(error)) {
			const MIN_ERROR_DELAY = 1000
			const time = performance.now() - connection.startTime
			if (time < MIN_ERROR_DELAY)
				await new Promise(r => setTimeout(r, MIN_ERROR_DELAY - time))
		}

		if (this.activeLease !== lease) return
		this.logger.i(M.i_connectionEnded, error)
		const chunk = this.connections.get(connection)
		if (!chunk) return

		if (!error) {
			connection.setPaused(false)
			try {
				do {
					// wait for stop event if prepare() returns void
					await (connection.prepare() || new Promise(setImmediate))
					if (this.activeLease !== lease) return
				} while (!await this.pipeConnectionToChunk(connection))
			} catch (pipeError: any) {
				if (!error && !isAbortError(pipeError)) error = pipeError
			}
		}
		if (this.activeLease !== lease) return
		// must flush before connection is deleted
		try {
			await this.flushBeforeRemove.sync(() => chunk.writer.flush())
		} catch (flushError: any) {
			if (!error && !isAbortError(flushError)) error = flushError
		}
		if (this.activeLease !== lease) return
		this.persistChunks()

		if (!this.connections.get(connection)) return
		// no connection rebinding; assert(connection <=> chunk)
		if (!error && chunk.remainingSize > 0 && chunk.totalSize < Infinity)
			error = new ReportedError(M.e_threadStopped)
		const directStorage = this.getDirectStorage()
		if (directStorage) this.updatedChunks.add(chunk)
		else this.syncProgress(this.getProgress([chunk]))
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
		if (directStorage) this.directWritePump.syncProgress()
	}

	private adjustThreads(initialConnection?: Connection) {
		assert(this.data.state == 'downloading' && this.firstChunk && this.lastChunk)
		if (initialConnection && (!this.data.canResume || !this.firstChunk.remainingSize)) {
			this.setChunkConnection(this.firstChunk, initialConnection)
		} else if (this.data.canResume && this.currentMaxThreads > this.connections.size) {
			this.addThreads(initialConnection)
		}
		if (!this.connections.size) void this.saveFile()
	}

	private addThreads(initialConnection?: Connection) {
		const slots = this.currentMaxThreads - this.connections.size
		const activeChunks = new Set(this.connections.values())
		const gaps: { chunk: Chunk, parts: number }[] = []
		for (const chunk of this.getChunks()) {
			if (activeChunks.has(chunk) || !chunk.remainingSize) continue
			gaps.push({ chunk, parts: 1 })
			if (gaps.length === slots) break
		}

		let minChunkSize = Math.max(1, this.data.minChunkSize * 1024)
		if (S.dynamicMinChunkSize) {
			minChunkSize = Math.max(minChunkSize, (this.averageSpeed || 0) *
				(this.cachedConnectionTimes.average() / 1000))
		}
		// Only split gaps. A request that is already in flight owns its full assigned range.
		for (let slot = gaps.length; slot < slots; slot++) {
			let largest: typeof gaps[number] | undefined
			let largestPartSize = minChunkSize
			for (const gap of gaps) {
				const partSize = Math.floor(gap.chunk.remainingSize / (gap.parts + 1))
				if (partSize < largestPartSize) continue
				largest = gap
				largestPartSize = partSize
			}
			if (!largest) break
			largest.parts++
		}

		const chunks: Chunk[] = []
		for (const { chunk, parts } of gaps) {
			const partSize = Math.floor(chunk.remainingSize / parts)
			chunks.push(chunk)
			let previous = chunk
			for (let i = 1; i < parts; i++) {
				previous = new Chunk(previous, this.chunkStorage.writer(chunk.currentPosition + i * partSize))
				chunks.push(previous)
			}
		}
		// Reuse the first response only when the task will read the entire file from it.
		const initialChunk = chunks[0]
		const reuseInitial = initialConnection && initialChunk === this.firstChunk &&
			initialChunk.remainingSize === this.data.totalSize
		if (initialConnection && !reuseInitial) initialConnection.abort()
		for (const chunk of chunks) {
			this.setChunkConnection(chunk, reuseInitial && chunk === initialChunk ? initialConnection : undefined)
		}
	}

	async saveFile() {
		if (this.finalization) return this.finalization
		if (this.activeLease) {
			return this.runFinalization(this.activeLease)
		}
		if (this.removed || (this.data.state !== 'downloading' &&
			!(this.data.finalizationReady && DownloadState.canStart(this.data.state)))) {
			return
		}
		const waitPromise = this.waitForPendingSave()
		this.enqueueInScheduler('save', true)
		return this.finalization ?? waitPromise
	}

	private runFinalization(lease: QueueReservation) {
		if (this.finalization) return this.finalization
		const operation = this.finalizeFile(lease)
		this.finalization = operation
		return operation.finally(() => {
			if (this.finalization === operation) this.finalization = undefined
			this.resolvePendingSaveWaiters()
		})
	}

	private async finalizeFile(lease: QueueReservation) {
		this.startTime = undefined
		assert(!this.connections.size)
		let releaseInFinally = true
		try {
			await this.flushBeforeRemove.sync(() => { })
			if (this.removed || this.activeLease !== lease || (this.data.state !== 'downloading' &&
				!(this.data.finalizationReady && DownloadState.canStart(this.data.state)))) {
				releaseInFinally = false
				return
			}
			this.timer.stop()
			this.logger.i(M.i_save)
			this.update({ state: 'saving', error: null })
			const directStorage = this.getDirectStorage()
			if (directStorage) {
				this.directWritePump.syncProgress(true)
				if (!this.data.finalizationReady) {
					await directStorage.persist(this.currentSize, true)
					await verifyTaskChecksum(this.data.checksum, len => this.getChecksum(len), msg => this.logger.i(msg))
					if (this.removed || this.activeLease !== lease) {
						releaseInFinally = false
						return
					}
					await this.commitUpdate({ finalizationReady: true, totalSize: this.currentSize })
				}
				if (this.removed || this.activeLease !== lease) {
					releaseInFinally = false
					return
				}
				const finalized = await finalizeDirectFileWithFallback(
					this.filenameFallbackContext(),
					directStorage,
					this.currentSize,
				)
				if (this.removed || this.activeLease !== lease) {
					releaseInFinally = false
					return
				}
				this.logger.i(M.i_completed, finalized.completedFilePath)
				await this.commitUpdate({
					completedFilePath: finalized.completedFilePath,
					filename: finalized.finalRelativePath,
					state: 'completed',
					completedDate: new Date(),
					contentAvailable: false,
					finalizationReady: false,
					queueOrder: undefined,
				})
				await directStorage.acknowledgePublication().catch(() => { })
				return
			}

			if (!this.data.finalizationReady) {
				await this.chunkStorage.persist(this.currentSize, true)
				await verifyTaskChecksum(this.data.checksum, len => this.getChecksum(len), msg => this.logger.i(msg))
				if (this.removed || this.activeLease !== lease) {
					releaseInFinally = false
					return
				}
				this.update({ finalizationReady: true, totalSize: this.currentSize })
			} else await verifyTaskChecksum(this.data.checksum, len => this.getChecksum(len), msg => this.logger.i(msg))
			if (this.removed || this.activeLease !== lease) {
				releaseInFinally = false
				return
			}
			const file = await this.chunkStorage.getFile()
			if (this.removed || this.activeLease !== lease) {
				releaseInFinally = false
				return
			}
			const blobURL = URL.createObjectURL(file)
			let downloadId: number
			try {
				const saveAs = {
					systemDefault: undefined, downloadFolder: false, alwaysAsk: true,
				}[S.saveFileTo]
				downloadId = await exportFileWithFallback(
					this.filenameFallbackContext(),
					blobURL,
					saveAs,
					id => { this.activeBrowserDownloadId = id },
				)
			} finally {
				this.activeBrowserDownloadId = undefined
				URL.revokeObjectURL(blobURL)
			}
			if (this.removed || this.activeLease !== lease) {
				releaseInFinally = false
				return
			}
			this.logger.i(M.i_completed, downloadId)
			this.update({
				fileAccessId: downloadId, state: 'completed', completedDate: new Date(),
				contentAvailable: !!S.keepCompletedTasksContent,
				finalizationReady: !!S.keepCompletedTasksContent,
				queueOrder: undefined,
			})
			if (!S.keepCompletedTasksContent) this.chunkStorage.reset()
		} catch (error: any) {
			if (this.activeLease === lease && !this.removed && !isAbortError(error)) {
				releaseInFinally = false
				this.fail(error)
			} else if (this.activeLease !== lease) {
				releaseInFinally = false
			}
		} finally {
			if (releaseInFinally) {
				this.releaseLease(lease)
			}
		}
	}

	private filenameFallbackContext(): FilenameFallbackContext {
		return {
			id: this.id,
			data: this.data,
			isRemoved: () => this.removed,
			updateFilename: filename => this.update({ filename }),
			logWarning: (message, details) => {
				if (details === undefined) this.logger.w(message)
				else this.logger.w(message, details)
			},
		}
	}

	async getChecksum(length: number) {
		const sentry = this.checksumSentry = {}
		return computeStorageChecksum(this.chunkStorage, this.currentSize, length, () => this.checksumSentry !== sentry)
	}

	private readonly flushBeforeRemove = new CriticalSection()

	private cancelDirectStart() {
		this.directStart = undefined
	}

	private cancelQueuedStart() {
		MultithreadedTask.queue.cancelQueued(this)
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
		this.directWritePump.clearProgressTimer()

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
			this.updatedChunks.clear()
			this.syncProgress({ reset: true, ...this.getProgress() })
		} else {
			const directStorage = this.getDirectStorage()
			const firstChunkSentry = this.firstChunk
			// (async) flush all active chunks; syncProgress
			const chunks = [...this.connections.values()]
			const draining = directStorage ? [...this.connections] : []
			const progressChunks = directStorage ? [...new Set([...this.updatedChunks, ...chunks])] : chunks
			if (directStorage) this.updatedChunks.clear()
			this.flushBeforeRemove.sync(async () => {
				if (directStorage) {
					// Acknowledge already queued writes before moving more data out of
					// the stopped readers. Drain one frame at a time before checkpointing.
					await this.directWritePump.drainWrites()
					if (firstChunkSentry !== this.firstChunk) return
					for (const [connection, chunk] of draining) {
						while (connection.bufferedBytes > 0 && chunk.remainingSize > 0) {
							const data = connection.read(Math.min(directStorage.maxWriteFrameBytes, chunk.remainingSize))
							if (!data?.byteLength) break
							await this.directWritePump.queueWrite(chunk, data)
							if (firstChunkSentry !== this.firstChunk) return
							chunk.currentSize += data.byteLength
							this.currentSize += data.byteLength
						}
					}
				}
				await Promise.all(chunks.map(chunk => chunk.writer.flush()))
			}).then(() => {
				if (firstChunkSentry !== this.firstChunk) return
				this.syncProgress(this.getProgress(progressChunks))
			}, () => { })
		}

		this.directWritePump.reset()
		this.connections.clear()
		this.timer.stop()
		this.startTime = undefined
	}

	protected getEditRefusal() {
		if (this.legacyMigrationInProgress) return { outcome: 'failed' as const, error: M.e_unknownError }
		return super.getEditRefusal()
	}

	protected applyEdit(data: Partial<MultithreadedTaskData>): void {
		const wasQueued = this.data.state === 'queued'
		const prevHost = this.getSubmittedHost()
		super.applyEdit(data)
		if (wasQueued && this.data.state === 'queued') {
			const nextHost = this.getSubmittedHost()
			if (nextHost !== prevHost) {
				MultithreadedTask.queue.updateQueuedHost(this.id, nextHost)
			}
		}
	}

	pause() {
		if (this.legacyMigrationInProgress || (!this.directStart && !DownloadState.canPause(this.data.state))) return
		this.cancelQueuedStart()
		const lease = this.activeLease
		this.activeLease = undefined
		if (lease) MultithreadedTask.queue.markStopping(this.id, lease.token)
		this.cancelDirectStart()
		this.logger.i(M.i_pause)
		this.update({ state: "paused", queueOrder: undefined })
		this.removeAllConnections()
		const directStorage = this.getDirectStorage()
		let cleanup: Promise<unknown>
		if (directStorage) {
			const firstChunkSentry = this.firstChunk
			cleanup = this.flushBeforeRemove.sync(async () => {
				if (firstChunkSentry !== this.firstChunk) return
				if (!this.removed && this.data.canResume) {
					await directStorage.persist(this.data.totalSize, false)
				}
				await directStorage.abortTransfer()
			}).catch(error => {
				if (!this.removed && firstChunkSentry === this.firstChunk) this.fail(error)
			})
		} else {
			this.persistChunks()
			cleanup = this.flushBeforeRemove.sync(() => { })
		}
		this.resolvePendingSaveWaiters()
		this.releaseLeaseAfterCleanup(lease, cleanup)
	}

	reset() {
		if (this.data.state === 'saving' || this.legacyMigrationInProgress) return
		this.cancelQueuedStart()
		const lease = this.activeLease
		this.activeLease = undefined
		if (lease) MultithreadedTask.queue.markStopping(this.id, lease.token)
		this.logger.i(M.i_reset)
		this.cancelDirectStart()
		this.update({ state: "paused", fileAccessId: null, completedFilePath: undefined,
			destination: undefined, totalSize: undefined, queueOrder: undefined,
			finalizationReady: false, contentAvailable: false, error: null })
		this.lastChunk = undefined
		this.currentSize = this.firstChunk ? this.firstChunk.currentSize : 0
		const directStorage = this.getDirectStorage()
		this.removeAllConnections(!directStorage)
		let cleanup: Promise<unknown>
		if (directStorage) {
			cleanup = this.flushBeforeRemove.sync(async () => {
				await directStorage.reset()
				directStorage.setDestination(undefined)
			}).catch(() => { })
		} else {
			cleanup = this.flushBeforeRemove.sync(() => { })
		}
		this.resolvePendingSaveWaiters()
		this.releaseLeaseAfterCleanup(lease, cleanup)
	}

	remove() {
		this.removed = true
		this.cancelQueuedStart()
		const lease = this.activeLease
		this.activeLease = undefined
		if (lease) MultithreadedTask.queue.markStopping(this.id, lease.token)
		this.cancelDirectStart()
		const browserDownloadId = this.activeBrowserDownloadId
		let cancelExport: Promise<void> | undefined
		if (browserDownloadId !== undefined) {
			cancelBrowserDownloadResult(browserDownloadId)
			cancelExport = browser.downloads.cancel(browserDownloadId)
		}
		const wasCompleted = this.data.state === 'completed'
		if (this.data.state === 'downloading')
			this.update({ state: "paused", queueOrder: undefined })
		this.removeAllConnections(false)
		const storage = this.chunkStorage as ChunkStorage | undefined
		const cleanup = this.flushBeforeRemove.sync(() => {
			if (wasCompleted && storage instanceof DirectFileChunkStorage) return
			return storage?.delete()
		})
		const settled = Promise.all([cleanup, this.finalization, cancelExport]
			.map(operation => operation?.catch(() => { })))
		if (this.data.fileAccessId != undefined && S.cascadeBuiltinTask)
			void removeBrowserDownload(this.data.fileAccessId)
		super.remove()
		this.resolvePendingSaveWaiters()
		this.releaseLeaseAfterCleanup(lease, settled)
	}

	fail(error: Error) {
		if (this.data.state === 'failed') return
		this.cancelQueuedStart()
		const lease = this.activeLease
		this.activeLease = undefined
		if (lease) MultithreadedTask.queue.markStopping(this.id, lease.token)
		this.cancelDirectStart()
		const e = ReportedError.convert(error, M.e_unknownError)
		this.logger.e(e.fullMessage, e.detail)
		this.update({ state: "failed", error: error.message, queueOrder: undefined })
		this.removeAllConnections()
		const directStorage = this.getDirectStorage()
		let cleanup: Promise<unknown>
		if (directStorage) {
			cleanup = this.flushBeforeRemove.sync(() => directStorage.abortTransfer()).catch(() => { })
		} else {
			cleanup = this.flushBeforeRemove.sync(() => { })
		}
		this.resolvePendingSaveWaiters()
		this.releaseLeaseAfterCleanup(lease, cleanup)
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

	private legacyMigrationHost(): LegacyMigrationHost {
		return {
			id: this.id,
			data: this.data,
			isRemoved: () => this.removed,
			isDirectStorage: () => Boolean(this.getDirectStorage()),
			isMigrationInProgress: () => this.legacyMigrationInProgress,
			setMigrationInProgress: (value) => { this.legacyMigrationInProgress = value },
			getStorage: () => this.chunkStorage,
			prepareStorageSwitch: async () => {
				this.removeAllConnections(false)
				await this.flushBeforeRemove.sync(() => { })
			},
			commitUpdate: (data) => this.commitUpdate(data),
			update: (data) => this.update(data),
			installDirectStorage: (directStorage, totalSize, committedRanges) => {
				directStorage.onError.listen(error => this.failStorage(error))
				this.chunkStorageClass = DirectFileChunkStorage
				this.chunkStorage = directStorage
				if (totalSize !== undefined && committedRanges) {
					this.firstChunk = undefined
					this.lastChunk = undefined
					this.currentSize = 0
					this.rebuildChunksFromRanges(directStorage, committedRanges, totalSize)
					this.syncProgress({ reset: true, ...this.getProgress() })
				} else if (totalSize === undefined && committedRanges === undefined && !this.data.finalizationReady) {
					this.firstChunk = undefined
					this.lastChunk = undefined
					this.currentSize = 0
					this.syncProgress({ reset: true, ...this.getProgress() })
				}
			},
			setCurrentSize: (size) => { this.currentSize = size },
			saveFile: () => this.saveFile(),
			start: () => this.start(),
		}
	}

	migrateToDirectStorage() {
		return migrateTaskToDirectStorage(this.legacyMigrationHost())
	}

	restartOnDirectStorage() {
		return restartTaskOnDirectStorage(this.legacyMigrationHost())
	}

	finishLegacyExport() {
		return finishLegacyTaskExport(this.legacyMigrationHost())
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
