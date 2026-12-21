(function () {
	const hrefGuard = typeof LinkHrefMutationGuard === 'function'
		? new LinkHrefMutationGuard()
		: undefined
	if (!hrefGuard) return

	let monitorEnabled = false
	let monitorChanged = false

	function handleClick(event: MouseEvent) {
		if (!event.isTrusted || event.defaultPrevented || !event.cancelable ||
			event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
			hrefGuard!.clearSnapshot()
			return
		}
		const link = event.composedPath().find((target): target is Element =>
			target instanceof Element && target.matches('a[href], area[href]'))
		if (!link) {
			hrefGuard!.clearSnapshot()
			return
		}
		const href = link.getAttribute('href')
		if (!href) {
			hrefGuard!.clearSnapshot()
			return
		}
		let url: URL
		try { url = new URL(href, link.baseURI) } catch {
			hrefGuard!.clearSnapshot()
			return
		}
		if (url.protocol !== 'http:' && url.protocol !== 'https:') {
			hrefGuard!.clearSnapshot()
			return
		}
		const fragmentIndex = url.href.indexOf('#')
		if (fragmentIndex !== -1 && url.href.slice(0, fragmentIndex) === location.href.split('#', 1)[0]) {
			hrefGuard!.clearSnapshot()
			return
		}
		hrefGuard!.recordMonitoredClick(link, url.href)
	}

	function queueClickHandler(event: MouseEvent) {
		if (!event.isTrusted || event.defaultPrevented) {
			hrefGuard!.clearSnapshot()
			return
		}
		// Append the listener during document bubbling so page window listeners run first.
		window.removeEventListener('click', handleClick)
		window.addEventListener('click', handleClick)
	}

	function handleMessage(message: unknown, sender: browser.runtime.MessageSender) {
		if (sender.id !== browser.runtime.id) return
		const payload = message as { type?: unknown; url?: unknown; submittedUrl?: unknown; originalUrl?: unknown } | null
		if (payload?.type !== 'mdm-restore-monitored-link-href' || typeof payload.url !== 'string') return
		hrefGuard!.restoreForMonitoredUrl(
			payload.url,
			typeof payload.submittedUrl === 'string' ? payload.submittedUrl : undefined,
			typeof payload.originalUrl === 'string' ? payload.originalUrl : undefined,
		)
	}

	function syncListener() {
		if (monitorEnabled) {
			hrefGuard!.attach(document, window)
			document.addEventListener('click', queueClickHandler)
			browser.runtime.onMessage.addListener(handleMessage)
		} else {
			hrefGuard!.detach()
			document.removeEventListener('click', queueClickHandler)
			window.removeEventListener('click', handleClick)
			browser.runtime.onMessage.removeListener(handleMessage)
		}
	}

	browser.storage.onChanged.addListener((changes, area) => {
		if (area !== 'local' || !changes.monitorDownload) return
		monitorChanged = true
		monitorEnabled = changes.monitorDownload.newValue === true
		syncListener()
	})
	void browser.storage.local.get('monitorDownload').then(settings => {
		if (!monitorChanged) monitorEnabled = settings.monitorDownload === true
		syncListener()
	})
})()
