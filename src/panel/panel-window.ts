export type PanelMode = 'popup' | 'window' | 'tab' | 'sidebar'

export function detectPanelMode(
	windowType: string | undefined,
	hasTab: boolean,
	isToolbarPopup: boolean
): PanelMode {
	if (windowType === 'popup') return 'window'
	if (hasTab) return 'tab'
	if (isToolbarPopup) return 'popup'
	return 'sidebar'
}

export function buildActivateWindowUpdate(
	state?: browser.windows.WindowState
): Parameters<typeof browser.windows.update>[1] {
	return state === 'minimized'
		? { focused: true, state: 'normal' }
		: { focused: true }
}
