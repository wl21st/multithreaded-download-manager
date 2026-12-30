(function () {
	const hrefGuard = typeof LinkHrefMutationGuard === 'function'
		? new LinkHrefMutationGuard()
		: undefined
	let clickSequence = 0
	let feedback: HTMLDivElement | undefined
	let feedbackTimer: number | undefined
	let optionClickEnabled = false
	let plainClickEnabled = false
	let optionClickChanged = false
	let plainClickChanged = false

	function readOptionClickReply(reply: unknown): { outcome?: string; reasons: string[] } {
		const fields = typeof reply === 'object' && reply !== null ? reply : {}
		const outcome = 'outcome' in fields && typeof fields.outcome === 'string' ? fields.outcome : undefined
		const reasons = 'reasons' in fields && Array.isArray(fields.reasons) ? fields.reasons.map(String) : []
		return { outcome, reasons }
	}

	function showFeedback(reply: unknown, x: number, y: number) {
		if (!feedback) {
			feedback = document.createElement('div')
			feedback.setAttribute('role', 'status')
			feedback.dataset.mdmDownloadStatus = ''
			feedback.style.cssText = `all: initial; position: fixed; z-index: 2147483647;
				box-sizing: border-box; max-width: 320px; max-width: min(320px, calc(100vw - 16px));
				padding: 7px 10px; border-radius: 6px; overflow-wrap: anywhere; white-space: pre-line;
				background: #25252b; color: #fff; font: 13px/1.4 system-ui, sans-serif;
				box-shadow: 0 2px 10px #0005; pointer-events: none;`
			document.documentElement.append(feedback)
		}
		const { outcome, reasons } = readOptionClickReply(reply)
		feedback.textContent = outcome === 'task-duplicate' ? [
			browser.i18n.getMessage('optionClickDownloadDuplicate'),
			...reasons,
			browser.i18n.getMessage('duplicateSkipReview'),
		].join('\n') : browser.i18n.getMessage(
			outcome === 'task-created-history-override' ? 'optionClickDownloadOverrideAdded' :
				outcome === 'task-created' ? 'optionClickDownloadAdded' : 'optionClickDownloadFailed'
		)
		feedback.style.left = '8px'
		feedback.style.top = '8px'
		const { offsetWidth, offsetHeight } = feedback
		feedback.style.left = `${Math.max(8, Math.min(x + 10, innerWidth - offsetWidth - 8))}px`
		feedback.style.top = `${Math.max(8, Math.min(y + 14, innerHeight - offsetHeight - 8))}px`
		clearTimeout(feedbackTimer)
		feedbackTimer = window.setTimeout(clearFeedback, 2200)
	}

	function clearFeedback() {
		clearTimeout(feedbackTimer)
		feedback?.remove()
		feedback = undefined
	}

	async function handleClick(event: MouseEvent) {
		if (!event.isTrusted || event.defaultPrevented || !event.cancelable || !event.detail ||
			event.button !== 0 || event.ctrlKey || event.metaKey) return
		const isOverrideClick = event.altKey && event.shiftKey
		if (event.shiftKey && !event.altKey) return

		let action: 'options' | 'download'
		let ignoreHistory = false
		if (isOverrideClick) {
			if (plainClickEnabled) {
				action = 'download'
				ignoreHistory = true
			} else if (optionClickEnabled) {
				action = 'options'
				ignoreHistory = true
			} else {
				return
			}
		} else {
			const isOptionClick = event.altKey
			if (isOptionClick && !optionClickEnabled) return
			if (!isOptionClick && !plainClickEnabled) return
			action = isOptionClick ? 'options' : 'download'
		}

		const link = event.composedPath().find((target): target is Element =>
			target instanceof Element && target.matches('a[href], area[href]'))
		if (!link) return
		const href = link.getAttribute('href')
		if (!href) return
		let url: URL
		try { url = new URL(href, link.baseURI) } catch { return }
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return
		if (action === 'download') {
			const fragmentIndex = url.href.indexOf('#')
			if (fragmentIndex !== -1 && url.href.slice(0, fragmentIndex) === location.href.split('#', 1)[0]) return
		}

		event.preventDefault()
		hrefGuard?.restoreIfMutated(link, 'click-shortcut')
		const sequence = ++clickSequence
		let reply: unknown
		try {
			const message = ignoreHistory
				? { type: 'option-click-download', action, url: url.href, ignoreHistory: true }
				: { type: 'option-click-download', action, url: url.href }
			reply = await browser.runtime.sendMessage(message)
		} catch { /* Report the rejected message as a failed submission. */ }
		if (sequence !== clickSequence) return
		if (action === 'options' && readOptionClickReply(reply).outcome === 'options-dialog') return
		showFeedback(reply, event.clientX, event.clientY)
	}

	function queueClickHandler(event: MouseEvent) {
		if (!event.isTrusted || event.defaultPrevented) return
		// Append the listener during document bubbling so the page's window listeners run first.
		window.removeEventListener('click', handleClick)
		window.addEventListener('click', handleClick)
	}

	function syncListener() {
		if (optionClickEnabled || plainClickEnabled) {
			hrefGuard?.attach(document, window)
			document.addEventListener('click', queueClickHandler)
		} else {
			hrefGuard?.detach()
			document.removeEventListener('click', queueClickHandler)
			window.removeEventListener('click', handleClick)
			clickSequence++
			clearFeedback()
		}
	}

	browser.storage.onChanged.addListener((changes, area) => {
		if (area !== 'local') return
		let updated = false
		if (changes.optionClickDownload) {
			optionClickChanged = true
			optionClickEnabled = changes.optionClickDownload.newValue === true
			updated = true
		}
		if (changes.plainClickDownload) {
			plainClickChanged = true
			plainClickEnabled = changes.plainClickDownload.newValue === true
			updated = true
		}
		if (updated) syncListener()
	})
	void browser.storage.local.get(['optionClickDownload', 'plainClickDownload']).then(settings => {
		if (!optionClickChanged) optionClickEnabled = settings.optionClickDownload === true
		if (!plainClickChanged) plainClickEnabled = settings.plainClickDownload === true
		syncListener()
	})
})()
