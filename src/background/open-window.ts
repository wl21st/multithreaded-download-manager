import { remoteProxy } from "../util/webext/remote.js";
import { S } from "./settings.js";
import { isWebExtOOPDisabled } from "./webext-oop.js";

const windowSizes: Record<string, [number, number]> = {
	'/dialog/create.html': [700, 600],
	'/dialog/edit.html': [700, 320],
	'/panel/panel.html': [640, 480],
}

const dialogWindowIds = new Map<number, /*pathname*/string>()
let lastDialogWindowId: number | undefined

function trySetLastDialogWindowId(id: number) {
	const pathname = dialogWindowIds.get(id)
	if (!pathname) return false
	if (S.dialogAlwaysOnTop && pathname.startsWith('/dialog/') ||
		S.panelWindowAlwaysOnTop && pathname.startsWith('/panel/')) {
		lastDialogWindowId = id
		return true
	}
	return false
}

export async function openPopupWindow(url: string) {
	if (!browser.windows /* Android */) {
		await browser.tabs.create({ url, active: true })
		return
	}

	const { pathname } = new URL(url, location.href)
	let [width, height] = windowSizes[pathname] || [500, 600]
	let left: number | undefined, top: number | undefined
	const isPanelWindow = pathname === '/panel/panel.html'
	const rememberSize = isPanelWindow || S.windowSize === 'remember'
	const rememberPosition = isPanelWindow || S.windowPosition === 'remember'
	let restoredPosition = false
	if (rememberSize || rememberPosition) {
		const value = localStorage.getItem(`windowExtents.${pathname}`)
		if (value) {
			try {
				const extents = JSON.parse(value)
				if (rememberSize &&
					typeof extents.width === 'number' && typeof extents.height === 'number') {
					width = isPanelWindow ? Math.max(240, extents.width) : extents.width
					height = isPanelWindow ? Math.max(200, extents.height) : extents.height
				}
				if (rememberPosition &&
					typeof extents.left === 'number' && typeof extents.top === 'number') {
					left = extents.left
					top = extents.top
					restoredPosition = true
				}
			} catch { }
		}
	}
	if (!restoredPosition && S.windowPosition === 'parentCenter') {
		const centerAt = await browser.windows.getLastFocused()
		left = Math.max(0, centerAt.left! +
			Math.floor((centerAt.width! - width) / 2))
		top = Math.max(0, centerAt.top! +
			Math.floor((centerAt.height! - height) / 2))
	}

	// Bug 1402110 unlikely to be fixed (window is blank without webext-oop)
	if (isWebExtOOPDisabled) height++

	const { id, width: newWidth, height: newHeight, left: newLeft, top: newTop,
		tabs, focused } = (await browser.windows.create({
			url, type: 'popup', width, height, left, top,
			incognito: S.openWindowIncognito || undefined,
		}))!
	dialogWindowIds.set(id!, pathname)
	if (focused) trySetLastDialogWindowId(id!)
	const updateInfo: Parameters<typeof browser.windows.update>[1] = {}
	if (newWidth !== width) updateInfo.width = width
	if (newHeight !== height) updateInfo.height = height
	if (left !== undefined && newLeft !== left) updateInfo.left = left
	if (top !== undefined && newTop !== top) updateInfo.top = top
	if (Object.keys(updateInfo).length)
		await browser.windows.update(id!, updateInfo)

	if (isWebExtOOPDisabled && tabs && tabs.length)
		await browser.tabs.executeScript(tabs[0].id!, {
			code: `window.postMessage({type: 'workaroundBlankPopup',
				height: ${Number(--height)}}, '*')`
		}).catch(() => { })
}

browser.windows.onRemoved.addListener(id => {
	dialogWindowIds.delete(id)
	if (lastDialogWindowId === id) lastDialogWindowId = undefined
})

async function dialogAlwaysOnTopHandler(windowId: number) {
	if (trySetLastDialogWindowId(windowId)) return
	if (lastDialogWindowId === undefined) return
	if ((await browser.windows.get(windowId)).type !== 'normal') return
	try {
		if ((await browser.windows.get(lastDialogWindowId)).state === 'minimized')
			return
		void browser.windows.update(lastDialogWindowId, { focused: true })
	} catch { }
}

export function updateDialogAlwaysOnTopHandler() {
	if (S.dialogAlwaysOnTop || S.panelWindowAlwaysOnTop) {
		browser.windows.onFocusChanged.addListener(dialogAlwaysOnTopHandler)
	} else {
		browser.windows.onFocusChanged.removeListener(dialogAlwaysOnTopHandler)
	}
	lastDialogWindowId = undefined
}

export async function openOptions() {
	if (S.showOptionsInDedicatedTab) {
		const optionsRemote = remoteProxy<import('../options/options')
			.OptionsRemote>('OptionsRemote')
		if (await optionsRemote.activateDedicated()) return
		void browser.tabs.create({ url: browser.runtime.getManifest().options_ui!.page })
	} else
		void browser.runtime.openOptionsPage()
}
