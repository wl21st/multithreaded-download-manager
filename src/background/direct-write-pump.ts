import { ChunkStorageWriter } from "./chunk-storage.js";
import { DIRECT_MAX_INFLIGHT_BYTES, DirectFileChunkStorage } from "./direct-chunk-storage.js";
import { Connection } from "./connection.js";

export interface DirectWritableChunk {
	writer: ChunkStorageWriter
	currentSize: number
	readonly remainingSize: number
}

export interface DirectWritePumpHost<TChunk extends DirectWritableChunk> {
	readonly connections: Map<Connection, TChunk>
	readonly updatedChunks: Set<TChunk>
	isDownloading(): boolean
	getDirectStorage(): DirectFileChunkStorage | undefined
	onBytesWritten(bytes: number): void
	syncProgressForChunks(chunks: TChunk[]): void
}

export class DirectWritePump<TChunk extends DirectWritableChunk> {
	private static readonly MAX_TASK_BUFFERED_BYTES = 4 * 1024 * 1024
	private static readonly TASK_LOW_WATER_BYTES = 2 * 1024 * 1024
	private static readonly COALESCE_FLUSH_MS = 150
	private static readonly PROGRESS_INTERVAL_MS = 250

	private active = false
	private queued = false
	private queuedBytes = 0
	private backpressurePaused = false
	private coalescing = false
	private coalesceTimer?: { id: ReturnType<typeof setTimeout>, deadline: number }
	private lastProgressSync = -Infinity
	private progressTimer?: ReturnType<typeof setTimeout>
	private readonly writes = new Set<Promise<void>>()

	constructor(private readonly host: DirectWritePumpHost<TChunk>) { }

	getWriteBudget(storage: DirectFileChunkStorage) {
		return Math.min(storage.maxWriteFrameBytes, DIRECT_MAX_INFLIGHT_BYTES - this.queuedBytes,
			storage.availableWriteBudget())
	}

	async waitForAnyWrite() {
		if (!this.writes.size) return false
		await Promise.race(this.writes)
		return true
	}

	drainWrites() {
		return Promise.all(this.writes)
	}

	queueWrite(chunk: TChunk, data: Uint8Array) {
		if (!data.byteLength) return Promise.resolve()
		this.queuedBytes += data.byteLength
		const write = chunk.writer.write(data).finally(() => {
			this.queuedBytes -= data.byteLength
			this.writes.delete(write)
			if (this.host.isDownloading()) {
				this.schedule()
			}
		})
		this.writes.add(write)
		return write
	}

	schedule() {
		if (!this.host.getDirectStorage()) return
		if (this.active) {
			this.queued = true
			return
		}
		this.run()
	}

	clearProgressTimer() {
		if (this.progressTimer !== undefined) {
			clearTimeout(this.progressTimer)
			this.progressTimer = undefined
		}
	}

	reset() {
		this.clearCoalesceTimer()
		this.backpressurePaused = false
		this.coalescing = false
	}

	syncProgress(immediate = false) {
		if (this.progressTimer !== undefined) {
			if (!immediate) return
			clearTimeout(this.progressTimer)
			this.progressTimer = undefined
		}
		if (!this.host.updatedChunks.size) return
		const now = performance.now()
		const delay = DirectWritePump.PROGRESS_INTERVAL_MS - (now - this.lastProgressSync)
		if (!immediate && delay > 0) {
			this.progressTimer = setTimeout(() => {
				this.progressTimer = undefined
				this.syncProgress()
			}, Math.ceil(delay))
			return
		}
		const chunks = [...this.host.updatedChunks]
		this.host.updatedChunks.clear()
		this.lastProgressSync = now
		this.host.syncProgressForChunks(chunks)
	}

	private clearCoalesceTimer() {
		if (this.coalesceTimer) {
			clearTimeout(this.coalesceTimer.id)
			this.coalesceTimer = undefined
		}
	}

	private scheduleCoalesceTimer(deadline: number) {
		if (this.coalesceTimer?.deadline === deadline) return
		this.clearCoalesceTimer()
		if (deadline === Infinity) return
		const id = setTimeout(() => {
			this.coalesceTimer = undefined
			this.schedule()
		}, Math.max(0, Math.ceil(deadline - performance.now())))
		this.coalesceTimer = { id, deadline }
	}

	private updateBackpressure(directStorage: DirectFileChunkStorage) {
		let totalConnBuffered = 0
		for (const conn of this.host.connections.keys()) totalConnBuffered += conn.bufferedBytes
		const totalBuffered = totalConnBuffered + this.queuedBytes
		const budget = this.getWriteBudget(directStorage)
		if (this.backpressurePaused) {
			if (totalBuffered <= DirectWritePump.TASK_LOW_WATER_BYTES && budget > 0) {
				this.backpressurePaused = false
			}
		} else if (totalBuffered >= DirectWritePump.MAX_TASK_BUFFERED_BYTES || budget <= 0) {
			this.backpressurePaused = true
		}
		// Allow the fullest readers to coalesce while reserving space for data
		// already in flight from the other connections.
		const frameBytes = directStorage.maxWriteFrameBytes
		const manyReaders = this.host.connections.size * frameBytes > DirectWritePump.MAX_TASK_BUFFERED_BYTES
		const coalescingThreshold = DirectWritePump.TASK_LOW_WATER_BYTES -
			frameBytes * (this.coalescing ? 2 : 1)
		this.coalescing = manyReaders && totalConnBuffered >= coalescingThreshold && !this.backpressurePaused
		let fullest: Connection | undefined
		let secondFullest: Connection | undefined
		if (this.coalescing) {
			for (const [conn, chunk] of this.host.connections) {
				const buffered = conn.bufferedBytes
				if (conn.isDone || !buffered || buffered >= chunk.remainingSize) continue
				if (buffered > (fullest?.bufferedBytes ?? 0)) {
					secondFullest = fullest
					fullest = conn
				} else if (buffered > (secondFullest?.bufferedBytes ?? 0)) {
					secondFullest = conn
				}
			}
		}
		for (const conn of this.host.connections.keys()) {
			const heldForCoalescing = fullest && conn !== fullest && conn !== secondFullest
			conn.setPaused(this.backpressurePaused || Boolean(heldForCoalescing))
		}
	}

	private pumpConnection(connection: Connection, chunk: TChunk, budget: number) {
		const receivedData = connection.read(budget)
		if (!receivedData?.byteLength) return false
		let writtenData = receivedData
		if (receivedData.byteLength > chunk.remainingSize) {
			writtenData = receivedData.subarray(0, chunk.remainingSize)
		}
		if (!connection.isDone && writtenData.byteLength === chunk.remainingSize) connection.abort()
		chunk.currentSize += writtenData.byteLength
		this.host.onBytesWritten(writtenData.byteLength)
		this.host.updatedChunks.add(chunk)
		void this.queueWrite(chunk, writtenData).catch(() => { })
		return true
	}

	private run() {
		const directStorage = this.host.getDirectStorage()
		if (!directStorage || this.active) return
		this.active = true
		try {
			do {
				this.queued = false
				if (!this.host.isDownloading()) break

				const now = performance.now()
				const flushBefore = now - DirectWritePump.COALESCE_FLUSH_MS
				const frameBytes = directStorage.maxWriteFrameBytes
				let pumpedAny = false
				const initialBudget = this.getWriteBudget(directStorage)
				if (initialBudget > 0) {
					// Give the oldest overdue reader first use of available write credit.
					let oldest: Connection | undefined
					for (const conn of this.host.connections.keys()) {
						if (conn.bufferedSince <= flushBefore && (!oldest || conn.bufferedSince < oldest.bufferedSince)) {
							oldest = conn
						}
					}
					if (oldest) pumpedAny = this.pumpConnection(oldest, this.host.connections.get(oldest)!, initialBudget)
				}
				let fullest: Connection | undefined
				for (const [connection, chunk] of this.host.connections) {
					if (!this.host.isDownloading()) break
					const budget = this.getWriteBudget(directStorage)
					if (budget <= 0) break

					const buffered = connection.bufferedBytes
					if (!buffered) continue
					const frameSize = Math.min(frameBytes, chunk.remainingSize, connection.isDone ? buffered : Infinity)
					const ready = buffered >= frameSize && budget >= frameSize
					if (!ready && connection.bufferedSince > flushBefore) {
						if (buffered > (fullest?.bufferedBytes ?? 0)) fullest = connection
						continue
					}
					pumpedAny = this.pumpConnection(connection, chunk, budget) || pumpedAny
				}

				this.updateBackpressure(directStorage)
				// Every reader is paused under backpressure. Use available credit
				// on the largest partial frame so acknowledgments can resume reads.
				if (this.backpressurePaused && !this.writes.size && fullest) {
					const budget = this.getWriteBudget(directStorage)
					if (budget > 0) {
						pumpedAny = this.pumpConnection(fullest, this.host.connections.get(fullest)!, budget) || pumpedAny
					}
				}
				this.syncProgress()

				let oldestBufferedSince = Infinity
				const nextBudget = this.getWriteBudget(directStorage)
				// A write acknowledgment wakes the pump when credit is exhausted.
				if (nextBudget > 0) {
					for (const conn of this.host.connections.keys()) {
						if (!conn.bufferedBytes) continue
						oldestBufferedSince = Math.min(oldestBufferedSince, conn.bufferedSince)
						if (pumpedAny && nextBudget >= frameBytes && conn.bufferedBytes >= frameBytes) {
							this.queued = true
							break
						}
					}
				}
				if (!this.queued) {
					this.scheduleCoalesceTimer(oldestBufferedSince + DirectWritePump.COALESCE_FLUSH_MS)
				}
			} while (this.queued && this.host.isDownloading())
		} finally {
			if (!this.host.isDownloading()) {
				this.clearCoalesceTimer()
			}
			this.active = false
		}
	}
}
