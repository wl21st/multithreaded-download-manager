import { M } from "../util/webext/i18n.js";
import { remoteSettings, Settings } from "./settings.js";
import { remoteProxy } from "../util/webext/remote.js";
import { migrateCustomCSSFromLegacyIDB, syncCustomCSSCache } from "./get-custom-css.js";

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
			document.head.appendChild(node)
		}
	} else if (existingThemeLink) {
		existingThemeLink.remove()
	}

	if (!disableCustomCSS) {
		let css = String(loaded.customCSS || '')
		if (!loaded.customCSSMigrated) {
			try {
				css = await migrateCustomCSSFromLegacyIDB({
					currentCSS: loaded.customCSS,
					migrated: loaded.customCSSMigrated,
				})
			} catch {
				css = String(await remoteProxy<import('../background/background')
					.BackgroundRemote>('BackgroundRemote').getCustomCSS() || '')
			}
		}
		syncCustomCSSCache(css)

		const existingStyle = document.getElementById('custom-css-style') as HTMLStyleElement | null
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
	browser.windows.getCurrent().then(({ id: thisId, type, left, top, width, height }) => {
		if (type !== 'popup') return
		const key = `windowExtents.${location.pathname}`

		let altExtentVars = (left === screenX && top === screenY &&
			width === outerWidth && height === outerHeight)
		browser.windows.onRemoved.addListener(id => {
			// If the tab is detached and the popup window is auto-closed, disable saving
			if (id === thisId) altExtentVars = false
		})

		window.addEventListener('beforeunload', () => {
			if (altExtentVars) {
				// Save the extents from alternative variables
				localStorage.setItem(key, JSON.stringify({
					left: screenX, top: screenY, width: outerWidth, height: outerHeight
				}))
			}
			browser.windows.getCurrent().then(({ id, left, top, width, height }) => {
				if (id !== thisId) return
				localStorage.setItem(key, JSON.stringify({ left, top, width, height }))
			})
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
