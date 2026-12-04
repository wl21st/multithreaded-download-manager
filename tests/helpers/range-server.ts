import * as http from 'node:http'

export interface RangeRouteConfig {
	data?: Uint8Array
	acceptRanges?: boolean
	contentDisposition?: string
	contentType?: string
	statusCode?: number
	overrideContentLength?: number
	omitContentLength?: boolean
	chunkSize?: number
	chunkDelayMs?: number
	abortAfterBytes?: number
	redirectTo?: string
	onRequest?: (req: http.IncomingMessage, res: http.ServerResponse) => boolean | void | Promise<boolean | void>
}

export interface RecordedRequest {
	method: string
	url: string
	headers: Record<string, string | string[] | undefined>
}

export function makeTestPayload(size: number, seed = 17): Uint8Array {
	const buf = new Uint8Array(size)
	for (let i = 0; i < size; i++) {
		buf[i] = (i * 31 + seed) & 0xff
	}
	return buf
}

export class RangeServer {
	private server: http.Server
	private routes = new Map<string, RangeRouteConfig>()
	private activeTimers = new Set<number>()
	readonly requests: RecordedRequest[] = []
	baseUrl = ''

	constructor() {
		this.server = http.createServer((req, res) => {
			void this.handleRequest(req, res)
		})
	}

	setRoute(pathname: string, config: RangeRouteConfig) {
		this.routes.set(pathname, config)
	}

	clearRoutes() {
		this.routes.clear()
		this.requests.length = 0
	}

	url(pathname: string) {
		return `${this.baseUrl}${pathname.startsWith('/') ? pathname : '/' + pathname}`
	}

	async start(): Promise<string> {
		await new Promise<void>(resolve => {
			this.server.listen(0, '127.0.0.1', () => resolve())
		})
		const addr = this.server.address()
		if (!addr || typeof addr === 'string') {
			throw new Error('Unexpected server address')
		}
		this.baseUrl = `http://127.0.0.1:${addr.port}`
		return this.baseUrl
	}

	async close(): Promise<void> {
		for (const id of this.activeTimers) clearTimeout(id)
		this.activeTimers.clear()
		this.server.closeAllConnections?.()
		await new Promise<void>((resolve, reject) => {
			this.server.close(err => (err ? reject(err) : resolve()))
		})
	}

	private wait(ms: number): Promise<void> {
		return new Promise(resolve => {
			const id = setTimeout(() => {
				this.activeTimers.delete(id)
				resolve()
			}, ms) as unknown as number
			this.activeTimers.add(id)
		})
	}

	private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse) {
		const reqUrl = req.url || '/'
		const pathname = new URL(reqUrl, 'http://127.0.0.1').pathname
		this.requests.push({
			method: req.method || 'GET',
			url: reqUrl,
			headers: { ...req.headers },
		})

		const route = this.routes.get(pathname)
		if (!route) {
			res.writeHead(404, { 'Content-Type': 'text/plain' })
			res.end('Not found')
			return
		}

		if (route.onRequest) {
			const handled = await route.onRequest(req, res)
			if (handled) return
		}

		if (route.redirectTo) {
			res.writeHead(302, { Location: route.redirectTo })
			res.end()
			return
		}

		if (route.statusCode && route.statusCode >= 400) {
			res.writeHead(route.statusCode, { 'Content-Type': 'text/plain' })
			res.end(`HTTP ${route.statusCode}`)
			return
		}

		const payload = route.data ?? new Uint8Array(0)
		const acceptRanges = route.acceptRanges !== false
		const headers: Record<string, string | number> = {
			'Content-Type': route.contentType || 'application/octet-stream',
			'Accept-Ranges': acceptRanges ? 'bytes' : 'none',
		}
		if (route.contentDisposition) {
			headers['Content-Disposition'] = route.contentDisposition
		}

		let start = 0
		let end = payload.length - 1
		let status = route.statusCode ?? 200

		const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined
		if (acceptRanges && rangeHeader) {
			const match = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim())
			if (match) {
				start = Number(match[1])
				end = match[2] ? Math.min(Number(match[2]), payload.length - 1) : payload.length - 1
				if (start >= payload.length && payload.length > 0) {
					res.writeHead(416, { 'Content-Range': `bytes */${payload.length}` })
					res.end()
					return
				}
				status = 206
				headers['Content-Range'] = `bytes ${start}-${end}/${payload.length}`
			}
		}

		const slice = payload.length === 0 ? payload : payload.subarray(start, end + 1)
		if (!route.omitContentLength) {
			headers['Content-Length'] = route.overrideContentLength ?? slice.length
		}

		res.writeHead(status, headers)

		const chunkSize = route.chunkSize && route.chunkSize > 0 ? route.chunkSize : slice.length || 1
		let offset = 0
		let written = 0
		let closed = false
		;(req as any).on?.('close', () => { closed = true })

		while (offset < slice.length) {
			if (closed) return
			if (route.chunkDelayMs && offset > 0) {
				await this.wait(route.chunkDelayMs)
				if (closed) return
			}
			const nextEnd = Math.min(offset + chunkSize, slice.length)
			let part = slice.subarray(offset, nextEnd)
			if (route.abortAfterBytes !== undefined && written + part.length >= route.abortAfterBytes) {
				const remaining = Math.max(0, route.abortAfterBytes - written)
				if (remaining > 0) res.write(part.subarray(0, remaining))
				res.destroy()
				return
			}
			res.write(part)
			written += part.length
			offset = nextEnd
		}
		res.end()
	}
}
