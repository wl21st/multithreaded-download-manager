import { MultithreadedTaskData } from "../common/task-data.js";
import { SimpleStorage } from "../util/storage.js";
import { ReportedError } from "../util/error.js";
import { ChunkStorage } from "./chunk-storage-base.js";
import { MutableFileChunkStorage } from "./chunk-storage.js";
import { DirectFileChunkStorage } from "./direct-chunk-storage.js";
import { createTaskDestinationSnapshot, resolveGlobalDestination } from "./destination.js";
import { NativeHostClient, NativeHostError, nativeHostClient } from "./native-host-client.js";

export interface LegacySegmentSlice {
	offset: number
	size: number
	readBytes: (start: number, end: number) => Promise<Uint8Array>
}

export async function measureSegmentedLegacyBytes(taskId: number): Promise<number> {
	try {
		const storage = await SimpleStorage.create('segments')
		const range = IDBKeyRange.bound([taskId], [taskId, []])
		let total = 0
		for await (const cursor of storage.entries(range, 'readonly')) {
			const blob = cursor.value as Blob
			if (blob && typeof blob.size === 'number') {
				total += blob.size
			}
		}
		return total
	} catch {
		return 0
	}
}

export async function* iterateSegmentedLegacySlices(taskId: number): AsyncIterable<LegacySegmentSlice> {
	const storage = await SimpleStorage.create('segments')
	const range = IDBKeyRange.bound([taskId], [taskId, []])
	const entries: { offset: number; blob: Blob }[] = []
	for await (const cursor of storage.entries(range, 'readonly')) {
		const [, offset] = cursor.primaryKey as [number, number]
		const blob = cursor.value as Blob
		if (blob && blob.size > 0) {
			entries.push({ offset, blob })
		}
	}
	for (const { offset, blob } of entries) {
		yield {
			offset,
			size: blob.size,
			readBytes: async (start: number, end: number) => {
				const buf = await blob.slice(start, end).arrayBuffer()
				return new Uint8Array(buf)
			},
		}
	}
}

export async function streamLegacyTaskToDirectStorage(params: {
	taskId: number
	legacyStorage: ChunkStorage
	storageAPI: 'SegmentedFile' | 'MutableFile'
	totalSize?: number
	finalizationReady?: boolean
	checksum?: string
	client?: NativeHostClient
}) {
	const client = params.client || nativeHostClient
	const validated = await resolveGlobalDestination(client)
	const stagedBytes = params.storageAPI === 'SegmentedFile'
		? await measureSegmentedLegacyBytes(params.taskId)
		: (params.totalSize || 0)
	const requiredBytes = Math.max(stagedBytes, params.totalSize || 0)

	if (validated.freeBytes !== undefined && requiredBytes > 0 && validated.freeBytes < requiredBytes) {
		throw new NativeHostError(
			'DISK_FULL',
			`Insufficient destination space for migration (requires ${requiredBytes} bytes, available ${validated.freeBytes} bytes).`
		)
	}

	const dest = createTaskDestinationSnapshot(params.taskId, validated)
	const directStorage = new DirectFileChunkStorage(params.taskId).setClient(client).setDestination(dest)
	await directStorage.init(false)
	let copiedBytes = 0
	try {
		await directStorage.openForTransfer({ isResume: false, expectedTotalSize: params.totalSize })
		const frameBytes = directStorage.maxWriteFrameBytes
		if (params.storageAPI === 'SegmentedFile') {
			for await (const seg of iterateSegmentedLegacySlices(params.taskId)) {
				for (let pos = 0; pos < seg.size; pos += frameBytes) {
					const end = Math.min(seg.size, pos + frameBytes)
					const bytes = await seg.readBytes(pos, end)
					await directStorage.writeFrame(seg.offset + pos, bytes)
					copiedBytes += bytes.byteLength
				}
			}
		} else {
			const { legacyStorage, totalSize } = params
			if (!(legacyStorage instanceof MutableFileChunkStorage) || totalSize === undefined) {
				throw new Error('MutableFile migration requires the legacy file and its expected size.')
			}
			const ranges = params.finalizationReady ? [[0, totalSize]] : legacyStorage.getCommittedRanges()
			if (!ranges.length || ranges.some(([start, length]) =>
				!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 ||
				length < 0 || start + length > totalSize)) {
				throw new Error('MutableFile migration requires a valid legacy checkpoint.')
			}
			for (const [start, length] of ranges) {
				let offset = start
				for await (const buf of legacyStorage.readSlices(start + length, start)) {
					const arr = new Uint8Array(buf)
					for (let pos = 0; pos < arr.byteLength; pos += frameBytes) {
						const slice = arr.subarray(pos, pos + frameBytes)
						await directStorage.writeFrame(offset, slice)
						offset += slice.byteLength
						copiedBytes += slice.byteLength
					}
				}
			}
		}

		const finalTotal = params.totalSize ?? copiedBytes
		await directStorage.persist(finalTotal, Boolean(params.finalizationReady))
		const committedRanges = directStorage.getCommittedRanges()

		if (params.finalizationReady) {
			const [range] = committedRanges
			if (finalTotal ? committedRanges.length !== 1 || range[0] !== 0 || range[1] !== finalTotal : committedRanges.length) {
				throw new Error('Legacy payload does not cover the expected file size.')
			}
			if (params.checksum) {
				await directStorage.verifyHostChecksum(params.checksum, finalTotal)
			}
		}

		await directStorage.abortTransfer()
		return { directStorage, destination: dest, committedRanges, totalSize: finalTotal }
	} catch (err) {
		// Clean up only the newly staged direct partial artifacts; legacy IndexedDB bytes remain intact.
		await directStorage.reset().catch(() => {})
		if (err instanceof NativeHostError || err instanceof ReportedError) throw err
		throw err instanceof Error ? err : new Error(String(err))
	}
}

export interface LegacyMigrationHost {
	readonly id: number
	readonly data: MultithreadedTaskData
	isRemoved(): boolean
	isDirectStorage(): boolean
	isMigrationInProgress(): boolean
	setMigrationInProgress(value: boolean): void
	getStorage(): ChunkStorage
	prepareStorageSwitch(): Promise<void>
	commitUpdate(data: Partial<MultithreadedTaskData>): Promise<void>
	update(data: Partial<MultithreadedTaskData>): void
	installDirectStorage(
		directStorage: DirectFileChunkStorage,
		totalSize: number | undefined,
		committedRanges?: [number, number][],
	): void
	setCurrentSize(size: number): void
	saveFile(): Promise<void>
	start(): Promise<void>
}

export async function migrateTaskToDirectStorage(host: LegacyMigrationHost) {
	if (host.isRemoved() || host.isMigrationInProgress() ||
		host.data.state === 'completed' || host.data.state === 'saving') {
		return { ok: false as const, error: 'Task cannot be migrated in its current state.' }
	}
	if (host.isDirectStorage()) return { ok: true as const }
	const legacyAPI = host.data.legacyStorageAPI || host.data.storageAPI
	if (legacyAPI !== 'SegmentedFile' && legacyAPI !== 'MutableFile') {
		return { ok: false as const, error: `Unsupported legacy storage backend: ${String(legacyAPI)}` }
	}
	const { finalizationReady, totalSize, checksum } = host.data
	if (!finalizationReady && (!host.data.canResume || totalSize === undefined)) {
		return { ok: false as const, error: 'The legacy task has no resumable checkpoint. Restart on Direct Storage to download it again.' }
	}

	host.setMigrationInProgress(true)
	const legacyStorage = host.getStorage()
	let staged: DirectFileChunkStorage | undefined
	try {
		await host.prepareStorageSwitch()
		const res = await streamLegacyTaskToDirectStorage({
			taskId: host.id, legacyStorage, storageAPI: legacyAPI, totalSize, finalizationReady, checksum,
		})
		staged = res.directStorage
		if (host.isRemoved()) throw new Error('Task was removed during migration.')
		await host.commitUpdate({
			storageAPI: 'DirectFile',
			destination: res.destination,
			totalSize: res.totalSize,
			state: 'paused',
			legacyTransitionState: 'migrated',
			legacyStagedBytes: undefined,
			error: null,
		})
		if (host.isRemoved()) throw new Error('Task was removed during migration.')
		staged = undefined
		if (finalizationReady) {
			host.installDirectStorage(res.directStorage, undefined)
			try { await legacyStorage.delete() } catch (error) { console.error(error) }
			host.setCurrentSize(res.totalSize)
			await host.saveFile()
			if ((host.data.state as string) !== 'completed') {
				return { ok: false as const, error: host.data.error || 'The migrated task could not be published.' }
			}
		} else {
			host.installDirectStorage(res.directStorage, res.totalSize, res.committedRanges)
			try { await legacyStorage.delete() } catch (error) { console.error(error) }
		}
		return { ok: true as const }
	} catch (error: any) {
		if (staged) await staged.reset().catch(() => { })
		const message = error instanceof Error ? error.message : String(error)
		if (!host.isRemoved()) host.update({ error: message })
		return { ok: false as const, error: message }
	} finally {
		host.setMigrationInProgress(false)
	}
}

export async function restartTaskOnDirectStorage(host: LegacyMigrationHost) {
	if (host.isRemoved() || host.isMigrationInProgress() || host.isDirectStorage() ||
		host.data.state === 'completed' || host.data.state === 'saving') {
		return { ok: false as const, error: 'Task cannot be restarted in its current state.' }
	}
	host.setMigrationInProgress(true)
	const oldStorage = host.getStorage()
	try {
		await host.prepareStorageSwitch()
		const directStorage = new DirectFileChunkStorage(host.id)
		await directStorage.init(false)
		if (host.isRemoved()) throw new Error('Task was removed during restart.')
		await host.commitUpdate({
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
		if (host.isRemoved()) throw new Error('Task was removed during restart.')
		host.installDirectStorage(directStorage, undefined)
		try { await oldStorage.delete() } catch (error) { console.error(error) }
	} catch (error: any) {
		const message = error instanceof Error ? error.message : String(error)
		if (!host.isRemoved()) host.update({ error: message })
		return { ok: false as const, error: message }
	} finally {
		host.setMigrationInProgress(false)
	}
	void host.start()
	return { ok: true as const }
}

export async function finishLegacyTaskExport(host: LegacyMigrationHost) {
	if (host.isRemoved() || host.isMigrationInProgress() || host.isDirectStorage() ||
		!host.data.finalizationReady || host.data.state === 'completed') {
		return { ok: false as const, error: 'Task is not eligible for legacy export completion.' }
	}
	if (host.data.state === 'failed') {
		host.update({ state: 'paused', error: null })
	}
	await host.saveFile()
	if ((host.data.state as string) === 'completed') {
		host.update({ legacyTransitionState: 'migrated', legacyStagedBytes: undefined })
		return { ok: true as const }
	}
	return { ok: false as const, error: host.data.error || 'Legacy export failed.' }
}
