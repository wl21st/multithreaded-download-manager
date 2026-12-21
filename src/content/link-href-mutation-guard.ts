interface LinkHrefSnapshot {
	element: Element
	hadHref: boolean
	href: string | null
}

interface MonitoredLinkSnapshot extends LinkHrefSnapshot {
	resolvedUrl: string
	timestamp: number
}

interface LinkHrefMutationGuardOptions {
	warn?: (message: string) => void
	monitoredTimeoutMs?: number
}

/**
 * Classic content-script guard that snapshots pre-gesture anchor `href`
 * attributes on pointerdown/mousedown/click and restores mutated values
 * generically when MDM cancels navigation.
 */
// `var` + class expression so a second evaluation in the same content-script world
// (monitor and option-click registrations both include this file) redefines instead of throwing.
var LinkHrefMutationGuard = class LinkHrefMutationGuard {
	// Must outlast the 15s options-popup wait in the background monitor.
	static readonly MONITORED_TIMEOUT_MS = 30000

	private readonly warn: (message: string) => void
	private readonly monitoredTimeoutMs: number
	private doc?: Document
	private win?: Window
	private snapshot?: LinkHrefSnapshot
	private monitored?: MonitoredLinkSnapshot
	private monitoredTimer?: ReturnType<typeof setTimeout>

	private readonly onPointerDown = (event: Event) => {
		this.captureSnapshot(event)
	}

	private readonly onMouseDown = (event: Event) => {
		this.captureSnapshot(event)
	}

	private readonly onClickCapture = (event: Event) => {
		this.captureSnapshot(event)
	}

	private readonly onPointerCancel = () => {
		this.clearSnapshot()
	}

	private readonly onWindowBlur = () => {
		this.clearSnapshot()
	}

	constructor(options?: LinkHrefMutationGuardOptions) {
		this.warn = options?.warn ?? (message => console.warn(message))
		this.monitoredTimeoutMs = options?.monitoredTimeoutMs ?? LinkHrefMutationGuard.MONITORED_TIMEOUT_MS
	}

	attach(doc: Document, win?: Window): void {
		this.detach()
		this.doc = doc
		this.win = win
		doc.addEventListener('pointerdown', this.onPointerDown, true)
		doc.addEventListener('mousedown', this.onMouseDown, true)
		doc.addEventListener('click', this.onClickCapture, true)
		doc.addEventListener('pointercancel', this.onPointerCancel, true)
		win?.addEventListener('blur', this.onWindowBlur)
	}

	detach(): void {
		if (this.doc) {
			this.doc.removeEventListener('pointerdown', this.onPointerDown, true)
			this.doc.removeEventListener('mousedown', this.onMouseDown, true)
			this.doc.removeEventListener('click', this.onClickCapture, true)
			this.doc.removeEventListener('pointercancel', this.onPointerCancel, true)
			this.doc = undefined
		}
		if (this.win) {
			this.win.removeEventListener('blur', this.onWindowBlur)
			this.win = undefined
		}
		this.clearSnapshot()
		this.clearMonitored()
	}

	clearSnapshot(): void {
		this.snapshot = undefined
	}

	clearMonitored(): void {
		if (this.monitoredTimer !== undefined) {
			clearTimeout(this.monitoredTimer)
			this.monitoredTimer = undefined
		}
		this.monitored = undefined
	}

	restoreIfMutated(link: Element, reason = 'click-shortcut'): boolean {
		if (!this.snapshot || this.snapshot.element !== link) return false
		const snapshot = this.snapshot
		this.snapshot = undefined
		return this.restoreSnapshot(snapshot, reason)
	}

	recordMonitoredClick(link: Element, resolvedUrl: string): boolean {
		if (!this.snapshot || this.snapshot.element !== link) return false
		const snapshot = this.snapshot
		this.snapshot = undefined
		if (!this.isMutated(snapshot)) return false
		this.clearMonitored()
		this.monitored = {
			...snapshot,
			resolvedUrl,
			timestamp: Date.now(),
		}
		const schedule = this.win?.setTimeout ?? setTimeout
		this.monitoredTimer = schedule(() => {
			this.clearMonitored()
		}, this.monitoredTimeoutMs)
		return true
	}

	restoreForMonitoredUrl(cancelledUrl: string, ...alternateUrls: Array<string | undefined>): boolean {
		if (!this.monitored) return false
		if (Date.now() - this.monitored.timestamp > this.monitoredTimeoutMs) {
			this.clearMonitored()
			return false
		}
		if (this.monitored.element.isConnected === false) {
			this.clearMonitored()
			return false
		}

		const monitoredKey = this.normalizeForComparison(this.monitored.resolvedUrl)
		if (!monitoredKey) {
			this.clearMonitored()
			return false
		}

		const candidateKey = this.normalizeForComparison(cancelledUrl)
		const keys = [candidateKey, ...alternateUrls.map(url => url ? this.normalizeForComparison(url) : null)]
		if (!keys.includes(monitoredKey)) {
			return false
		}

		const snapshot = this.monitored
		this.clearMonitored()
		return this.restoreSnapshot(snapshot, 'monitor-download')
	}

	private findLink(event: Event): Element | undefined {
		const path = typeof event.composedPath === 'function' ? event.composedPath() : []
		return path.find((target): target is Element =>
			target instanceof Element && target.matches('a, area'))
	}

	private captureSnapshot(event: Event): void {
		const mouseEvent = event as MouseEvent
		if (!event.isTrusted || mouseEvent.button !== 0) return
		const link = this.findLink(event)
		if (!link) {
			if (event.type === 'pointerdown' || event.type === 'mousedown') {
				this.clearSnapshot()
			}
			return
		}
		if (this.snapshot && this.snapshot.element === link) {
			return
		}
		this.snapshot = {
			element: link,
			hadHref: link.hasAttribute('href'),
			href: link.getAttribute('href'),
		}
	}

	private isMutated(snapshot: LinkHrefSnapshot): boolean {
		return snapshot.element.hasAttribute('href') !== snapshot.hadHref ||
			snapshot.element.getAttribute('href') !== snapshot.href
	}

	private restoreSnapshot(snapshot: LinkHrefSnapshot, reason: string): boolean {
		if (!this.isMutated(snapshot)) return false
		const currentHref = snapshot.element.getAttribute('href')
		if (snapshot.hadHref) {
			snapshot.element.setAttribute('href', snapshot.href ?? '')
		} else {
			snapshot.element.removeAttribute('href')
		}
		const fromText = currentHref === null
			? '<absent>'
			: this.formatUrlForLog(currentHref, snapshot.element.baseURI)
		const toText = snapshot.hadHref
			? this.formatUrlForLog(snapshot.href ?? '', snapshot.element.baseURI)
			: '<absent>'
		this.warn(`[MDM] Restored click-mutated link href (${reason}): ${fromText} -> ${toText}`)
		return true
	}

	private formatUrlForLog(rawUrl: string, baseURI?: string): string {
		try {
			const parsed = new URL(rawUrl, baseURI || this.win?.location?.href)
			if (parsed.username || parsed.password) {
				parsed.username = ''
				parsed.password = ''
			}
			return parsed.href
		} catch {
			return rawUrl.replace(/\/\/[^/@\s]+@/, '//')
		}
	}

	private normalizeForComparison(rawUrl: string): string | null {
		try {
			const parsed = new URL(rawUrl.trim(), this.win?.location?.href)
			if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
			parsed.hash = ''
			if (parsed.search.length >= 2 && parsed.search.startsWith('?')) {
				const segments = parsed.search.slice(1).split('?')
				while (
					segments.length >= 2 &&
					segments[segments.length - 1] !== '' &&
					segments[segments.length - 1] === segments[segments.length - 2]
				) {
					segments.pop()
				}
				parsed.search = `?${segments.join('?')}`
			}
			return parsed.href
		} catch {
			return null
		}
	}
}
