interface LinkHrefSnapshot {
	element: Element
	href: string | null
}

interface MonitoredLinkSnapshot extends LinkHrefSnapshot {
	postClickHref: string
	resolvedUrl: string
	cancelled: boolean
}

interface MonitoredLinkClicks {
	clicks: MonitoredLinkSnapshot[]
	expiresAt: number
	timer: ReturnType<typeof setTimeout>
}

type LinkGesturePhase = 'pointerdown' | 'mousedown' | 'click'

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
	private snapshot?: LinkHrefSnapshot & { phase: LinkGesturePhase }
	private readonly monitored = new Map<Element, MonitoredLinkClicks>()

	private readonly onPointerDown = (event: Event) => {
		this.captureSnapshot(event, 'pointerdown')
	}

	private readonly onMouseDown = (event: Event) => {
		this.captureSnapshot(event, 'mousedown')
	}

	private readonly onClickCapture = (event: Event) => {
		this.captureSnapshot(event, 'click')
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
		for (const link of this.monitored.keys()) this.clearMonitored(link)
	}

	clearSnapshot(): void {
		this.snapshot = undefined
	}

	private clearMonitored(link: Element): void {
		const pending = this.monitored.get(link)
		if (pending) clearTimeout(pending.timer)
		this.monitored.delete(link)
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
		this.clearSnapshot()
		const postClickHref = link.getAttribute('href')
		const url = this.normalizeForComparison(resolvedUrl)
		if (postClickHref === null || postClickHref === snapshot.href || !url) return false

		const now = Date.now()
		const pending = this.monitored.get(link)
		const latest = pending?.clicks[pending.clicks.length - 1]
		// Carry earlier gestures forward only if this one started from their last mutation.
		const clicks = pending && now < pending.expiresAt && latest?.postClickHref === snapshot.href
			? pending.clicks : []
		clicks.push({
			...snapshot,
			postClickHref,
			resolvedUrl: url,
			cancelled: false,
		})
		this.clearMonitored(link)
		this.monitored.set(link, {
			clicks,
			expiresAt: now + this.monitoredTimeoutMs,
			timer: setTimeout(() => this.monitored.delete(link), this.monitoredTimeoutMs),
		})
		return true
	}

	restoreForMonitoredUrl(cancelledUrl: string): boolean {
		const url = this.normalizeForComparison(cancelledUrl)
		if (!url) return false
		const now = Date.now()
		let match: { click: MonitoredLinkSnapshot; clicks: MonitoredLinkSnapshot[] } | undefined
		for (const [link, { clicks, expiresAt }] of this.monitored) {
			const latest = clicks[clicks.length - 1]
			if (now >= expiresAt || !link.isConnected || link.getAttribute('href') !== latest.postClickHref) {
				this.clearMonitored(link)
				continue
			}
			const click = clicks.find(click => !click.cancelled && click.resolvedUrl === url)
			if (!click) continue
			// The request URL alone can't identify which of two links was cancelled.
			if (match) return false
			match = { click, clicks }
		}
		if (!match) return false

		const { click, clicks } = match
		click.cancelled = true
		// Unwind only the cancelled tail; a newer click may still be allowed to navigate.
		let snapshot: MonitoredLinkSnapshot | undefined
		while (clicks[clicks.length - 1]?.cancelled) {
			snapshot = clicks.pop()
		}
		if (clicks.length === 0) this.clearMonitored(click.element)
		if (!snapshot) return false
		return this.restoreSnapshot(snapshot, 'monitor-download')
	}

	private findLink(event: Event): Element | undefined {
		const path = typeof event.composedPath === 'function' ? event.composedPath() : []
		return path.find((target): target is Element =>
			target instanceof Element && target.matches('a, area'))
	}

	private captureSnapshot(event: Event, phase: LinkGesturePhase): void {
		const mouseEvent = event as MouseEvent
		if (!event.isTrusted || mouseEvent.button !== 0) return
		const link = this.findLink(event)
		if (!link) {
			this.clearSnapshot()
			return
		}
		const previous = this.snapshot
		const followsPointerDown = phase === 'mousedown' && previous?.phase === 'pointerdown'
		const followsPress = phase === 'click' && mouseEvent.detail !== 0 && previous?.phase !== 'click'
		if (previous?.element === link && (followsPointerDown || followsPress)) {
			previous.phase = phase
		} else {
			this.snapshot = { element: link, href: link.getAttribute('href'), phase }
		}
	}

	private restoreSnapshot(snapshot: LinkHrefSnapshot, reason: string): boolean {
		const currentHref = snapshot.element.getAttribute('href')
		if (currentHref === snapshot.href) return false
		if (snapshot.href === null) {
			snapshot.element.removeAttribute('href')
		} else {
			snapshot.element.setAttribute('href', snapshot.href)
		}
		const fromText = currentHref === null
			? '<absent>'
			: this.formatUrlForLog(currentHref, snapshot.element.baseURI)
		const toText = snapshot.href === null
			? '<absent>'
			: this.formatUrlForLog(snapshot.href, snapshot.element.baseURI)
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
			return parsed.href
		} catch {
			return null
		}
	}
}
