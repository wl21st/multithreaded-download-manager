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
		setHeader(name: string, value: string | number | readonly string[]): this
		writeHead(statusCode: number, headers?: Record<string, string | number>): this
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

declare module 'node:crypto' {
	export function randomFillSync<T extends ArrayBufferView>(buffer: T): T
	export function createHash(algorithm: string): {
		update(data: string | Uint8Array): any
		digest(encoding: 'hex'): string
	}
}

declare module 'node:fs' {
	export function existsSync(path: string): boolean
	export function readFileSync(path: string, encoding: 'utf-8'): string
	export function readdirSync(path: string, options?: { withFileTypes: true }): any[]
	export function writeFileSync(path: string, data: string, encoding?: 'utf-8'): void
	export function mkdirSync(path: string, options?: { recursive?: boolean }): string | undefined
	export function unlinkSync(path: string): void
	export function copyFileSync(src: string, dest: string): void
	export function statSync(path: string): { isFile(): boolean; isDirectory(): boolean; mtimeMs: number; size: number }
	export function mkdtempSync(prefix: string): string
	export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void
}

declare module 'node:process' {
	export const execPath: string
	export const platform: string
	const _default: {
		execPath: string
		platform: string
	}
	export default _default
}

declare module 'node:os' {
	export function tmpdir(): string
}

declare module 'node:path' {
	export function resolve(...paths: string[]): string
	export function join(...paths: string[]): string
	export function dirname(p: string): string
}

declare module 'node:url' {
	export function fileURLToPath(url: string): string
}

declare module 'node:module' {
	export function createRequire(filename: string): (id: string) => any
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
