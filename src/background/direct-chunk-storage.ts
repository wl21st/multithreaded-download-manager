import '../util/polyfills.js';
import { TaskDestination } from "../common/task-data.js";
import { CriticalSection } from "../util/promise.js";
import { ChunkStorage, ChunkStorageWriter } from "./chunk-storage-base.js";
import {
	createTaskDestinationSnapshot,
	resolveGlobalDestination,
	validateExistingTaskDestination,
} from "./destination.js";
import {
	FinalizeTaskResult,
	NativeHostClient,
	NativeHostError,
	nativeHostClient,
} from "./native-host-client.js";

interface OpenTransferOptions {
	isResume: boolean
	expectedTotalSize?: number
	subfolder?: string
}

interface OpenedTransfer {
	destination: TaskDestination
	committedRanges: [number, number][]
	partialSize: number
}

export const DIRECT_MAX_INFLIGHT_BYTES = 4 * 1024 * 1024 // 4 MiB
export const DIRECT_MAX_INFLIGHT_FRAMES = 16
export const DIRECT_CHECKPOINT_INTERVAL_BYTES = 4 * 1024 * 1024 // 4 MiB
export const DIRECT_CHECKPOINT_INTERVAL_MS = 2000 // 2s

export class DirectFileChunkStorage extends ChunkStorage {
	static readonly isAvailable = true

	readonly flushInterval = 2

	private client: NativeHostClient = nativeHostClient
	private destination?: TaskDestination
	private isOpen = false
	private finalized = false
	private disposed = false

	private inflightBytes = 0
	private inflightFrames = 0
	private uncheckpointedBytes = 0
	private lastCheckpointTime = 0
	private committedRanges: [number, number][] = []
	private partialSize = 0
	private readonly creditWaiters: (() => void)[] = []
	private readonly transferSection = new CriticalSection()
	private disconnectSub?: { destroy(): void }
	private terminalError?: Error

	setClient(client: NativeHostClient) {
		this.detachDisconnectListener()
		this.client = client
		return this
	}

	setDestination(destination?: TaskDestination) {
		this.destination = destination
		return this
	}

	getDestination() {
		return this.destination
	}

	getCommittedRanges() {
		return this.committedRanges.map(r => [r[0], r[1]] as [number, number])
	}

	getInflightFrames() {
		return this.inflightFrames
	}

	get maxWriteFrameBytes() {
		return this.client.maxWriteChunkBytes
	}

	availableWriteBudget() {
		if (!this.isOpen || this.terminalError || this.disposed || this.inflightFrames >= DIRECT_MAX_INFLIGHT_FRAMES) {
			return 0
		}
		return Math.max(0, DIRECT_MAX_INFLIGHT_BYTES - this.inflightBytes)
	}

	private notifyCreditWaiters() {
		while (this.creditWaiters.length) {
			const wake = this.creditWaiters.shift()!
			wake()
		}
	}

	private attachDisconnectListener() {
		if (this.disconnectSub) return
		this.disconnectSub = this.client.onDisconnect.listen((err: NativeHostError) => {
			if (!this.isOpen) return
			this.isOpen = false
			this.terminalError = err
			this.notifyCreditWaiters()
			this.onError.dispatch(err)
		})
	}

	private detachDisconnectListener() {
		if (this.disconnectSub) {
			this.disconnectSub.destroy()
			this.disconnectSub = undefined
		}
	}

	async init(_isLoaded: boolean) {
		this.terminalError = undefined
		this.disposed = false
	}

	async openForTransfer(options: OpenTransferOptions): Promise<OpenedTransfer> {
		return this.transferSection.sync(() => this.openLocked(options))
	}

	private async openLocked(options: OpenTransferOptions): Promise<OpenedTransfer> {
		if (this.isOpen && this.destination) {
			return { destination: this.destination, committedRanges: this.committedRanges, partialSize: this.partialSize }
		}
		this.terminalError = undefined
		this.disposed = false
		this.finalized = false
		this.attachDisconnectListener()

		let dest = this.destination
		if (!dest) {
			const validated = await resolveGlobalDestination(this.client)
			dest = createTaskDestinationSnapshot(this.id, validated, options.subfolder)
			this.destination = dest
		} else {
			const validated = await validateExistingTaskDestination(dest, this.client)
			dest = {
				...dest,
				realRoot: validated.realRoot,
				deviceId: validated.deviceId,
			}
			this.destination = dest
		}

		const opened = await this.client.openTask({
			taskUuid: dest.taskUuid,
			taskId: this.id,
			rootPath: dest.realRoot || dest.rootPath,
			isResume: options.isResume,
			expectedTotalSize: options.expectedTotalSize,
		})
		this.isOpen = true
		this.committedRanges = opened.committedRanges
		this.partialSize = opened.partialSize
		this.uncheckpointedBytes = 0
		this.lastCheckpointTime = performance.now()
		return {
			destination: dest,
			committedRanges: opened.committedRanges,
			partialSize: opened.partialSize,
		}
	}

	async load(totalSize: number): Promise<ChunkStorageWriter[]> {
		if (this.destination) {
			await this.openForTransfer({ isResume: true, expectedTotalSize: totalSize })
		}
		return this.committedRanges.map(
			([start, len]) => new DirectFileChunkStorage.Writer(this, start, len)
		)
	}

	writer(startPosition: number): ChunkStorageWriter {
		return new DirectFileChunkStorage.Writer(this, startPosition)
	}

	async writeFrame(offset: number, slice: Uint8Array): Promise<void> {
		if (!slice.byteLength) return
		if (this.terminalError) throw this.terminalError
		if (!this.isOpen || !this.destination) {
			throw new NativeHostError('VOLUME_UNAVAILABLE', 'Direct storage partial file is not open')
		}

		if (slice.byteLength > this.maxWriteFrameBytes) {
			throw new NativeHostError('INVALID_REQUEST', 'Direct storage write exceeds the negotiated frame limit')
		}
		while (this.availableWriteBudget() < slice.byteLength) {
			await new Promise<void>(resolve => this.creditWaiters.push(resolve))
			if (this.terminalError) throw this.terminalError
			if (!this.isOpen) {
				throw new NativeHostError('HELPER_DISCONNECTED', 'Direct storage handle closed while waiting for write budget')
			}
		}

		this.inflightFrames++
		this.inflightBytes += slice.byteLength
		try {
			await this.client.writeChunk({
				taskUuid: this.destination.taskUuid,
				offset,
				data: slice,
			})
			this.uncheckpointedBytes += slice.byteLength
		} catch (err: any) {
			const error = err instanceof Error ? err : new NativeHostError('IO_ERROR', String(err))
			this.terminalError = error
			this.onError.dispatch(error)
			throw error
		} finally {
			this.inflightFrames = Math.max(0, this.inflightFrames - 1)
			this.inflightBytes = Math.max(0, this.inflightBytes - slice.byteLength)
			this.notifyCreditWaiters()
		}
	}

	async maybeCheckpoint(totalSize?: number) {
		if (!this.isOpen || this.disposed) return
		const now = performance.now()
		if (
			this.uncheckpointedBytes >= DIRECT_CHECKPOINT_INTERVAL_BYTES ||
			(this.uncheckpointedBytes > 0 && now - this.lastCheckpointTime >= DIRECT_CHECKPOINT_INTERVAL_MS)
		) {
			await this.persist(totalSize, false)
		}
	}

	async persist(totalSize: number | undefined, _final: boolean): Promise<void> {
		if (this.terminalError) throw this.terminalError
		if (!this.isOpen || !this.destination || this.disposed) return
		await this.transferSection.sync(async () => {
			if (this.terminalError) throw this.terminalError
			if (!this.isOpen || !this.destination || this.disposed) return
			const res = await this.client.checkpoint({
				taskUuid: this.destination.taskUuid,
				totalSize,
			})
			this.committedRanges = res.committedRanges
			this.uncheckpointedBytes = 0
			this.lastCheckpointTime = performance.now()
		})
	}

	async verifyHostChecksum(expectedHex: string | undefined, expectedTotalSize: number, length = 64) {
		if (!this.destination) {
			throw new NativeHostError('VOLUME_UNAVAILABLE', 'Direct storage destination is missing')
		}
		await this.openForTransfer({ isResume: true, expectedTotalSize })
		const hashLen = expectedHex ? expectedHex.length : length
		const algorithm = hashLen === 64 ? 'sha256' : 'sha1'
		return await this.client.verifyChecksum({
			taskUuid: this.destination.taskUuid,
			algorithm,
			expectedHex,
			expectedTotalSize,
		})
	}

	async finalizeToDisk(params: {
		relativeTargetPath: string
		expectedTotalSize: number
		checksum?: string
	}): Promise<FinalizeTaskResult> {
		if (!this.destination) {
			throw new NativeHostError('VOLUME_UNAVAILABLE', 'Direct storage destination is missing')
		}
		const res = await this.transferSection.sync(async () => {
			if (!this.isOpen) {
				await validateExistingTaskDestination(this.destination!, this.client)
			}
			return await this.client.finalizeTask({
				taskUuid: this.destination!.taskUuid,
				rootPath: this.destination!.realRoot || this.destination!.rootPath,
				relativeTargetPath: params.relativeTargetPath,
				expectedTotalSize: params.expectedTotalSize,
				checksum: params.checksum,
			})
		})
		this.isOpen = false
		this.finalized = true
		this.detachDisconnectListener()
		return res
	}

	async acknowledgePublication() {
		const dest = this.destination
		if (dest) {
			await validateExistingTaskDestination(dest, this.client)
			await this.client.cleanupTask({ taskUuid: dest.taskUuid, rootPath: dest.realRoot || dest.rootPath })
		}
	}

	async abortTransfer() {
		await this.transferSection.sync(async () => {
			const dest = this.destination
			const wasOpen = this.isOpen
			this.isOpen = false
			this.detachDisconnectListener()
			this.notifyCreditWaiters()
			if (wasOpen && dest) {
				await this.client.abortTask({ taskUuid: dest.taskUuid }).catch(() => {})
			}
		})
	}

	async getFile(): Promise<File> {
		throw new NativeHostError('INVALID_REQUEST', 'DirectFileChunkStorage writes directly to disk and does not expose an in-memory Blob/File.')
	}

	async reset() {
		await this.transferSection.sync(async () => {
			this.disposed = true
			this.isOpen = false
			this.finalized = false
			this.committedRanges = []
			this.uncheckpointedBytes = 0
			this.terminalError = undefined
			this.detachDisconnectListener()
			this.notifyCreditWaiters()
			if (this.destination) {
				await this.client.cleanupTask({
					taskUuid: this.destination.taskUuid,
					rootPath: this.destination.realRoot || this.destination.rootPath,
				}).catch(() => {})
			}
		})
	}

	async delete() {
		if (this.finalized) {
			this.detachDisconnectListener()
			await this.acknowledgePublication()
			return
		}
		await this.reset()
	}

	async *readSlices(_totalSize: number): AsyncIterable<ArrayBuffer> {
		throw new NativeHostError('INVALID_REQUEST', 'Use verifyHostChecksum() for bounded host-side checksum verification.')
	}
}

export namespace DirectFileChunkStorage {
	export class Writer extends ChunkStorageWriter {
		protected readonly parent!: DirectFileChunkStorage

		protected async doWrite(data: Uint8Array) {
			if (!data.length) return
			const frameBytes = this.parent.maxWriteFrameBytes
			for (let offset = 0; offset < data.length; offset += frameBytes) {
				const slice = data.subarray(offset, offset + frameBytes)
				await this.parent.writeFrame(this.startPosition + this.writtenSize, slice)
				this.writtenSize += slice.byteLength
			}
		}

		protected async doFlush() {
			await this.parent.persist(undefined, false)
		}
	}
}
