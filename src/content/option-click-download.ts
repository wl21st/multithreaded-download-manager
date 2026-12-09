(function () {
	let clickSequence = 0
	let feedback: HTMLDivElement | undefined
	let feedbackTimer: number | undefined
	let settingsChanged = false

	function showFeedback(outcome: unknown, x: number, y: number) {
		if (!feedback) {
			feedback = document.createElement('div')
			feedback.setAttribute('role', 'status')
			feedback.dataset.mdmDownloadStatus = ''
			feedback.style.cssText = `all: initial; position: fixed; z-index: 2147483647;
				box-sizing: border-box; max-width: 320px; max-width: min(320px, calc(100vw - 16px));
				padding: 7px 10px; border-radius: 6px; overflow-wrap: anywhere;
				background: #25252b; color: #fff; font: 13px/1.4 system-ui, sans-serif;
				box-shadow: 0 2px 10px #0005; pointer-events: none;`
			document.documentElement.append(feedback)
		}
		const key = outcome === 'task-created' ? 'optionClickDownloadAdded' :
			outcome === 'task-duplicate' ? 'optionClickDownloadDuplicate' : 'optionClickDownloadFailed'
		feedback.textContent = browser.i18n.getMessage(key)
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
			event.button !== 0 || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return

		const link = event.composedPath().find((target): target is Element =>
			target instanceof Element && target.matches('a[href], area[href]'))
		if (!link) return
		const href = link.getAttribute('href')
		if (!href) return
		let url: URL
		try { url = new URL(href, link.baseURI) } catch { return }
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return

		event.preventDefault()
		const sequence = ++clickSequence
		let outcome: unknown
		try {
			outcome = await browser.runtime.sendMessage({ type: 'option-click-download', url: url.href })
		} catch { /* Report the rejected message as a failed submission. */ }
		if (sequence === clickSequence) showFeedback(outcome, event.clientX, event.clientY)
	}

	function setEnabled(enabled: boolean) {
		if (enabled) {
			window.addEventListener('click', handleClick)
		} else {
			window.removeEventListener('click', handleClick)
			clickSequence++
			clearFeedback()
		}
	}

	browser.storage.onChanged.addListener((changes, area) => {
		if (area !== 'local' || !changes.optionClickDownload) return
		settingsChanged = true
		setEnabled(changes.optionClickDownload.newValue === true)
	})
	void browser.storage.local.get('optionClickDownload').then(settings => {
		if (!settingsChanged) setEnabled(settings.optionClickDownload === true)
	})
})()
