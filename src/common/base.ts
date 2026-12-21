import { M } from "../util/webext/i18n.js";
import { remoteSettings, Settings } from "./settings.js";
import { backgroundRemote } from "./common.js";

export const THEME_CACHE_KEY = 'themeCache'

export function syncThemeCache(theme: string) {
	try {
		if (theme) localStorage.setItem(THEME_CACHE_KEY, theme)
		else localStorage.removeItem(THEME_CACHE_KEY)
	} catch { }
}

export async function applyBaseAppearance(
	loaded: Pick<Settings, 'theme' | 'customCSS' | 'customCSSMigrated'>,
	disableCustomCSS: boolean,
) {
	const theme = loaded.theme || ''
	document.documentElement.dataset.theme = theme
	syncThemeCache(theme)

	const existingThemeLink = document.getElementById('theme-stylesheet') as HTMLLinkElement | null
	const existingStyle = document.getElementById('custom-css-style') as HTMLStyleElement | null
	if (theme) {
		const href = `/common/theme/${encodeURIComponent(theme)}.css`
		if (existingThemeLink) {
			if (existingThemeLink.getAttribute('href') !== href)
				existingThemeLink.setAttribute('href', href)
		} else {
			const node = document.createElement('link')
			node.id = 'theme-stylesheet'
			node.rel = 'stylesheet'
			node.href = href
			document.head.insertBefore(node, existingStyle)
		}
	} else if (existingThemeLink) {
		existingThemeLink.remove()
	}

	if (!disableCustomCSS) {
		const css = loaded.customCSSMigrated
			? loaded.customCSS
			: await backgroundRemote.getCustomCSS() ?? loaded.customCSS
		if (css) {
			if (existingStyle) {
				if (existingStyle.textContent !== css) existingStyle.textContent = css
			} else {
				const node = document.createElement('style')
				node.id = 'custom-css-style'
				node.textContent = css
				document.head.appendChild(node)
			}
		} else if (existingStyle) {
			existingStyle.remove()
		}
	}
}

export function initBasePage() {
	browser.windows.getCurrent().then(({ id: thisId, type, state, left, top, width, height }) => {
		if (type !== 'popup') return
		const key = `windowExtents.${location.pathname}`
		const isPanel = location.pathname === '/panel/panel.html'
		let normalWidth = state === 'normal' ? width : undefined
		let normalHeight = state === 'normal' ? height : undefined
		let altExtentVars = (left === screenX && top === screenY &&
			width === outerWidth && height === outerHeight)
		let saveTimer: ReturnType<typeof setTimeout> | undefined
		const saveExtents = (closing = false) => {
			// On close, the window query may not finish. For the panel, only use
			// synchronous coordinates if they still match its last normal size.
			if (closing && altExtentVars && (!isPanel ||
				(normalWidth === outerWidth && normalHeight === outerHeight))) {
				localStorage.setItem(key, JSON.stringify({
					left: screenX, top: screenY, width: outerWidth, height: outerHeight
				}))
			}
			void browser.windows.getCurrent().then(({ id, state, left, top, width, height }) => {
				if (id !== thisId || (isPanel && state !== 'normal')) return
				normalWidth = width
				normalHeight = height
				localStorage.setItem(key, JSON.stringify({ left, top, width, height }))
			}).catch(() => {}) // The window may close before Firefox returns its bounds.
		}
		browser.windows.onRemoved.addListener(id => {
			// If the tab is detached and the popup window is auto-closed, disable saving
			if (id === thisId) {
				altExtentVars = false
				if (saveTimer !== undefined) {
					clearTimeout(saveTimer)
					saveTimer = undefined
				}
			}
		})

		if (isPanel) {
			window.addEventListener('resize', () => {
				if (saveTimer !== undefined) clearTimeout(saveTimer)
				saveTimer = setTimeout(() => {
					saveTimer = undefined
					saveExtents()
				}, 200)
			})
		}

		window.addEventListener('beforeunload', () => {
			if (saveTimer !== undefined) {
				clearTimeout(saveTimer)
				saveTimer = undefined
			}
			saveExtents(true)
		})
	})

	document.documentElement.dataset.path = location.pathname
		.toLowerCase().replace(/^\//, '').replace(/\.html$/i, '')

	const subtitle = document.body.dataset.subtitle as keyof I18nMessages
	function updateDocumentTitle(suffix = M.extensionName) {
		document.title = subtitle ? `${M[subtitle]} - ${suffix}` : suffix
	}
	updateDocumentTitle()

	const favicon = document.querySelector('link[rel="icon"]') as HTMLLinkElement
	const originalFavicon = favicon.href
	let faviconCache = localStorage.getItem('faviconCache')
	if (faviconCache) favicon.setAttribute('href', faviconCache)

	void async function () {
		const { theme, iconColor, shortenTabTitle, customCSS, customCSSMigrated } =
			await remoteSettings.load([
				'theme', 'iconColor', 'shortenTabTitle', 'customCSS', 'customCSSMigrated',
			])
		await applyBaseAppearance(
			{ theme, customCSS, customCSSMigrated },
			document.body.dataset.disableCustomCss !== undefined,
		)

		if (iconColor.startsWith('alt-')) {
			faviconCache = `/icons/alt/${iconColor}.svg`
			favicon.setAttribute('href', faviconCache)
			localStorage.setItem('faviconCache', faviconCache)
		} else if (faviconCache) {
			faviconCache = null
			favicon.setAttribute('href', originalFavicon)
			localStorage.removeItem('faviconCache')
		}

		if (shortenTabTitle) updateDocumentTitle(shortenTabTitle)
	}()

	const domContentLoaded = new Promise(resolve =>
		document.addEventListener("DOMContentLoaded", resolve))

	window.addEventListener("message", event => {
		if (event.source == window && event.data &&
			event.data.type == "workaroundBlankPopup") {
			domContentLoaded.then(() =>
				browser.windows.update(browser.windows.WINDOW_ID_CURRENT,
					{ height: event.data.height }))
		}
	})
}

if (typeof document !== 'undefined' &&
	typeof document.querySelector === 'function' &&
	document.body &&
	document.querySelector('link[rel="icon"]')) {
	initBasePage()
}
