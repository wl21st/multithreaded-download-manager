import { S } from "./settings.js";
import { ConnectionInfo } from "./connection.js";

interface SiteHandler {
	(url: string, signal: AbortSignal): Promise<Partial<ConnectionInfo>>
}

const siteHandlerMap = new Map<string, SiteHandler>([
	// Google Drive
	['.googleusercontent.com.', async (url, signal) => {
		const { hostname, pathname } = new URL(url)
		if (!/^doc-[-\w]+-docs\.googleusercontent\.com$/.test(hostname)) return {}
		const id = pathname.replace(new URL('.', url).pathname, '')
		const response = await fetch(`https://drive.google.com/file/d/${id}/view`,
			{ credentials: "include", signal })
		if (!response.ok) return {}
		const text = await response.text()
		const match = /\[null,"[^\r\n]+\[null,(?:null|\d+),"(\d+)"\]/.exec(text)
		if (match && match[1] && Number.isSafeInteger(Number(match[1])))
			return { totalSize: Number(match[1]) }
		return {}
	}],
])

export class SiteHandlerInvoker {
	private lastController?: AbortController

	abortLast() { if (this.lastController) this.lastController.abort() }

	invoke(url: string) {
		if (!S.useSiteHandlers) return undefined
		try {
			let suffix = '.' + new URL(url).hostname.toLowerCase() + '.'
			for (; suffix; suffix = suffix.replace(/.[^.]*/, '')) {
				const handler = siteHandlerMap.get(suffix)
				if (!handler) continue

				const controller = this.lastController = new AbortController()
				const timer = setTimeout(() => controller.abort(), 10000)
				try {
					return handler(url, controller.signal).finally(() => clearTimeout(timer))
				} catch (error) {
					clearTimeout(timer)
					throw error
				}
			}
		} catch { }
		return undefined
	}
}