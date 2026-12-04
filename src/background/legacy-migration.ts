import { SimpleStorage } from "../util/storage.js";
import { ReportedError } from "../util/error.js";
import { ChunkStorage } from "./chunk-storage-base.js";
import { DIRECT_MAX_WRITE_FRAME_BYTES, DirectFileChunkStorage } from "./direct-chunk-storage.js";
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
	relativeTargetPath: string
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
	await directStorage.openForTransfer({
		isResume: false,
		expectedTotalSize: params.totalSize,
	})

	let copiedBytes = 0
	try {
		if (params.storageAPI === 'SegmentedFile') {
			for await (const seg of iterateSegmentedLegacySlices(params.taskId)) {
				for (let pos = 0; pos < seg.size; pos += DIRECT_MAX_WRITE_FRAME_BYTES) {
					const end = Math.min(seg.size, pos + DIRECT_MAX_WRITE_FRAME_BYTES)
					const bytes = await seg.readBytes(pos, end)
					await directStorage.writeFrame(seg.offset + pos, bytes)
					copiedBytes += bytes.byteLength
				}
			}
		} else {
			let offset = 0
			for await (const buf of params.legacyStorage.readSlices(params.totalSize || 0)) {
				const arr = new Uint8Array(buf)
				for (let pos = 0; pos < arr.byteLength; pos += DIRECT_MAX_WRITE_FRAME_BYTES) {
					const slice = arr.subarray(pos, Math.min(arr.byteLength, pos + DIRECT_MAX_WRITE_FRAME_BYTES))
					await directStorage.writeFrame(offset + pos, slice)
					copiedBytes += slice.byteLength
				}
				offset += arr.byteLength
			}
		}

		const finalTotal = params.totalSize !== undefined ? params.totalSize : copiedBytes
		await directStorage.persist(finalTotal, Boolean(params.finalizationReady))

		if (params.finalizationReady) {
			if (params.checksum) {
				await directStorage.verifyHostChecksum(params.checksum, finalTotal)
			}
			const finalized = await directStorage.finalizeToDisk({
				relativeTargetPath: params.relativeTargetPath,
				expectedTotalSize: finalTotal,
				checksum: params.checksum || undefined,
			})
			return {
				directStorage,
				destination: dest,
				committedRanges: [[0, finalTotal]] as [number, number][],
				copiedBytes,
				finalized,
			}
		}

		const committedRanges = directStorage.getCommittedRanges()
		await directStorage.abortTransfer()
		return {
			directStorage,
			destination: dest,
			committedRanges,
			copiedBytes,
			finalized: undefined as undefined,
		}
	} catch (err) {
		// Clean up only the newly staged direct partial artifacts; legacy IndexedDB bytes remain intact.
		await directStorage.reset().catch(() => {})
		if (err instanceof NativeHostError || err instanceof ReportedError) throw err
		throw err instanceof Error ? err : new Error(String(err))
	}
}
