declare module 'node:test' {
	export interface TestContext {
		name: string
		after(fn: () => any): void
		beforeEach(fn: () => any): void
		afterEach(fn: () => any): void
	}
	export interface TestOptions {
		skip?: boolean | string
		todo?: boolean | string
		timeout?: number
	}
	export function describe(name: string, fn: () => any): void
	export function describe(name: string, options: TestOptions, fn: () => any): void
	export function it(name: string, fn: (t: TestContext) => any): void
	export function it(name: string, options: TestOptions, fn: (t: TestContext) => any): void
	export function test(name: string, fn: (t: TestContext) => any): void
	export function test(name: string, options: TestOptions, fn: (t: TestContext) => any): void
	export function before(fn: () => any): void
	export function after(fn: () => any): void
	export function beforeEach(fn: () => any): void
	export function afterEach(fn: () => any): void
}

declare module 'node:assert/strict' {
	export function ok(value: unknown, message?: string): asserts value
	export function equal<T>(actual: unknown, expected: T, message?: string): asserts actual is T
	export function notEqual(actual: unknown, expected: unknown, message?: string): void
	export function deepEqual<T>(actual: unknown, expected: T, message?: string): asserts actual is T
	export function match(value: string, regExp: RegExp, message?: string): void
	export function throws(fn: () => unknown, error?: RegExp | Function | Object, message?: string): void
	export function rejects(block: (() => Promise<unknown>) | Promise<unknown>, error?: RegExp | Function | Object, message?: string): Promise<void>
	export function doesNotThrow(fn: () => unknown, message?: string): void
	export function fail(message?: string): never
	const _default: {
		ok: typeof ok
		equal: typeof equal
		notEqual: typeof notEqual
		deepEqual: typeof deepEqual
		match: typeof match
		throws: typeof throws
		rejects: typeof rejects
		doesNotThrow: typeof doesNotThrow
		fail: typeof fail
	}
	export default _default
}

declare module 'node:http' {
	export interface IncomingMessage {
		method?: string
		url?: string
		headers: Record<string, string | string[] | undefined>
	}
	export interface ServerResponse {
		statusCode: number
		on(event: 'close', listener: () => void): this
		setHeader(name: string, value: string | number | readonly string[]): this
		writeHead(statusCode: number, headers?: Record<string, string | number>): this
		flushHeaders(): void
		write(chunk: string | Uint8Array): boolean
		end(data?: string | Uint8Array): void
		destroy(error?: Error): void
	}
	export interface Server {
		listen(port?: number, host?: string, cb?: () => void): this
		address(): { port: number; address: string; family: string } | string | null
		close(cb?: (err?: Error) => void): this
		closeAllConnections?(): void
	}
	export function createServer(
		listener: (req: IncomingMessage, res: ServerResponse) => void
	): Server
}

declare var Buffer: {
	from(value: string, encoding?: 'utf8' | 'utf-8' | 'base64' | 'hex' | 'utf16le'): BufferInstance
	from(value: ArrayLike<number> | ArrayBufferLike | Uint8Array): BufferInstance
	alloc(size: number, fill?: number): BufferInstance
	allocUnsafe(size: number): BufferInstance
	concat(list: readonly Uint8Array[], totalLength?: number): BufferInstance
	byteLength(string: string, encoding?: 'utf8' | 'utf-8'): number
	isBuffer(obj: unknown): obj is BufferInstance
}
interface BufferInstance extends Uint8Array {
	toString(encoding?: 'utf8' | 'utf-8' | 'base64' | 'hex' | 'utf16le', start?: number, end?: number): string
	readUInt32LE(offset?: number): number
	writeUInt32LE(value: number, offset?: number): number
	write(string: string, offset?: number, length?: number, encoding?: 'utf8' | 'utf-8'): number
	subarray(begin?: number, end?: number): BufferInstance
	equals(otherBuffer: Uint8Array): boolean
}

declare module 'node:crypto' {
	export function randomFillSync<T extends ArrayBufferView>(buffer: T): T
	export function randomUUID(): string
	export function createHash(algorithm: string): {
		update(data: string | Uint8Array): any
		digest(encoding: 'hex'): string
	}
}

declare module 'node:fs' {
	export function existsSync(path: string): boolean
	export function readFileSync(path: string, encoding: 'utf-8' | 'utf8'): string
	export function readFileSync(path: string): BufferInstance
	export function readdirSync(path: string, options?: { withFileTypes: true }): any[]
	export function writeFileSync(path: string, data: string | Uint8Array, encoding?: 'utf-8' | 'utf8'): void
	export function mkdirSync(path: string, options?: { recursive?: boolean }): string | undefined
	export function unlinkSync(path: string): void
	export function copyFileSync(src: string, dest: string): void
	export function symlinkSync(target: string, path: string, type?: string): void
	export function chmodSync(path: string, mode: number): void
	export function statSync(path: string): { isFile(): boolean; isDirectory(): boolean; mtimeMs: number; size: number; mode: number; dev: number }
	export function lstatSync(path: string): { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean; mtimeMs: number; size: number }
	export function realpathSync(path: string): string
	export function mkdtempSync(prefix: string): string
	export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void
}

declare module 'node:fs/promises' {
	export function link(existingPath: string, newPath: string): Promise<void>
	export function readFile(path: string, encoding: 'utf-8' | 'utf8'): Promise<string>
	export function readFile(path: string): Promise<BufferInstance>
	export function writeFile(path: string, data: string | Uint8Array, encoding?: 'utf-8' | 'utf8'): Promise<void>
	export function mkdir(path: string, options?: { recursive?: boolean }): Promise<string | undefined>
	export function stat(path: string): Promise<{ isFile(): boolean; isDirectory(): boolean; size: number; dev: number }>
	export function lstat(path: string): Promise<{ isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean; size: number }>
	export function realpath(path: string): Promise<string>
	export function readdir(path: string): Promise<string[]>
	export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>
}

declare module 'node:process' {
	export const execPath: string
	export const platform: string
	export const env: Record<string, string | undefined>
	const _default: {
		execPath: string
		platform: string
		env: Record<string, string | undefined>
	}
	export default _default
}

declare module 'node:os' {
	export function tmpdir(): string
	export function homedir(): string
}

declare module 'node:path' {
	export const sep: string
	export function resolve(...paths: string[]): string
	export function join(...paths: string[]): string
	export function dirname(p: string): string
	export function basename(p: string, ext?: string): string
	export function relative(from: string, to: string): string
	export const posix: typeof import('node:path')
	export const win32: typeof import('node:path')
}

declare module 'node:url' {
	export function fileURLToPath(url: string): string
	export function pathToFileURL(path: string): URL
}

declare module 'node:stream' {
	export class PassThrough {
		write(chunk: Uint8Array | string): boolean
		end(chunk?: Uint8Array | string): void
		on(event: string, listener: (...args: any[]) => void): this
		once(event: string, listener: (...args: any[]) => void): this
		destroy(): void
	}
}

declare module 'node:child_process' {
	export interface ChildProcess {
		stdin: { write(chunk: Uint8Array): boolean; end(): void }
		stdout: { on(event: string, listener: (...args: any[]) => void): any }
		stderr: { on(event: string, listener: (...args: any[]) => void): any }
		once(event: string, listener: (...args: any[]) => void): this
		kill(signal?: string): boolean
		exitCode: number | null
	}
	export function spawn(command: string, args?: string[], options?: any): ChildProcess
	export function execFile(
		file: string,
		args: string[],
		options: any,
		callback?: (error: Error | null, stdout: string, stderr: string) => void
	): ChildProcess
}

declare module 'node:module' {
	export function createRequire(filename: string): (id: string) => any
}

declare module 'node:vm' {
	export function createContext(sandbox?: Record<string, any>): Record<string, any>
	export function runInContext(code: string, contextifiedObject: Record<string, any>): any
}

declare module 'fake-indexeddb' {
	export const indexedDB: IDBFactory
	export const IDBKeyRange: typeof globalThis.IDBKeyRange
}

declare module 'fake-indexeddb/lib/FDBFactory' {
	export class FDBFactory implements IDBFactory {
		cmp(first: any, second: any): number
		databases(): Promise<IDBDatabaseInfo[]>
		deleteDatabase(name: string): IDBOpenDBRequest
		open(name: string, version?: number): IDBOpenDBRequest
	}
	export default FDBFactory
}
