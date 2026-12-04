import { SimpleEventListener } from '../util/event.js';
import { unreachable } from "../util/error.js";

type TypeOfChunkStorage = { new(id: number): ChunkStorage } & typeof ChunkStorage
export interface ChunkStorageClass extends TypeOfChunkStorage { }

export abstract class ChunkStorage {
	static readonly isAvailable: boolean

	constructor(readonly id: number) { }
	abstract init(isLoaded: boolean): Promise<void>
	abstract load(totalSize: number): Promise<ChunkStorageWriter[]>
	abstract writer(startPosition: number): ChunkStorageWriter
	abstract persist(totalSize: number | undefined, final: boolean): Promise<void>
	abstract getFile(): Promise<File> // must call persist(totalSize, true) first
	abstract reset(): void | Promise<void> // all writers are invalidated
	abstract delete(): void | Promise<void> // other methods can still be called
	abstract readSlices(totalSize: number): AsyncIterable<ArrayBuffer>
	readonly onError = new SimpleEventListener<[Error]>()
	abstract readonly flushInterval: number // seconds
}

export class ChunkStorageWriter {
	private promise = Promise.resolve()

	constructor(
		protected readonly parent: ChunkStorage | undefined,
		readonly startPosition: number,
		public writtenSize = 0,
	) { }

	private sync(fn: () => Promise<void>) {
		const result = this.promise.then(fn)
		this.promise = result.catch(error => {
			this.promise = this.promise.then(() => { }, () => { })
			if (this.parent) this.parent.onError.dispatch(error)
		})
		return result
	}

	// CANNOT reorder
	write(data: Uint8Array) { return this.sync(() => this.doWrite(data)) }
	flush() { return this.sync(() => this.doFlush()) }

	// NOT thread safe
	protected async doWrite(_data: Uint8Array) { unreachable() }
	protected async doFlush() { }
}
