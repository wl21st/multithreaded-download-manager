import { isValidProtocolURL } from "../common/common.js";
import { TaskData } from "../common/task-data.js";
import { TaskFormSubmissionMode } from "../dialog/task-form.js";
import { M } from "../util/webext/i18n.js";

export const WEBPAGE_MENU_IDS = {
	parent: 'link-context-menu',
	download: 'link-context-menu-download',
	paused: 'link-context-menu-add-paused',
	options: 'link-context-menu-options',
	separator: 'link-context-menu-separator',
	manager: 'link-context-menu-open-manager',
} as const

export const WEBPAGE_MENU_ACTIONS = ['download', 'paused', 'options', 'manager'] as const
export type WebpageMenuAction = (typeof WEBPAGE_MENU_ACTIONS)[number]

export const WEBPAGE_MENU_CONTEXTS: browser.menus.ContextType[] = ['link', 'selection']
export const WEBPAGE_MENU_DOCUMENT_PATTERNS = ['http://*/*', 'https://*/*']

type OnShownData = Parameters<Parameters<typeof browser.menus.onShown.addListener>[0]>[0]
type OnClickData = Parameters<Parameters<typeof browser.menus.onClicked.addListener>[0]>[0]

export interface WebpageMenuClickInfo {
	linkUrl?: string
	selectionText?: string
}

export interface WebpageMenuTabInfo {
	id?: number
	url?: string
}

export interface WebpageMenuDeps {
	openPanelIn: (position: 'tab' | 'window' | 'sidebar') => Promise<unknown>
	openPopupWindow: (url: string) => Promise<unknown>
	createTask: (data: Readonly<TaskData>) => Promise<unknown>
	getURL: (path: string) => string
	listenVisibility: (fn: (value?: boolean) => void) => unknown
	menus: {
		create: typeof browser.menus.create
		update: typeof browser.menus.update
		refresh?: typeof browser.menus.refresh
		onShown?: {
			addListener: (fn: (info: OnShownData, tab?: browser.tabs.Tab) => void) => void
		}
	}
	labels?: {
		title: string
		download: string
		paused: string
		options: string
		manager: string
	}
}

export type WebpageMenuOutcome =
	| { outcome: 'ignored-action' }
	| { outcome: 'manager' }
	| { outcome: 'selection-dialog'; url: string; mode: TaskFormSubmissionMode }
	| { outcome: 'ignored-unsupported-link' }
	| { outcome: 'options-dialog'; url: string }
	| { outcome: 'task-created'; task: unknown }
	| { outcome: 'task-duplicate' }
	| { outcome: 'task-failed'; error: string }

function isWebpageMenuAction(action: string): action is WebpageMenuAction {
	return (WEBPAGE_MENU_ACTIONS as readonly string[]).includes(action)
}

export function buildSelectedLinksDialogUrl(
	baseUrl: string,
	mode: TaskFormSubmissionMode,
	sourceTabId?: number
): string {
	const url = new URL(baseUrl)
	const params = new URLSearchParams({
		selectedLinks: '1',
		mode: mode === 'paused' ? 'paused' : 'download',
	})
	if (typeof sourceTabId === 'number' && Number.isSafeInteger(sourceTabId) && sourceTabId >= 0) {
		params.set('sourceTabId', String(sourceTabId))
	}
	url.search = params.toString()
	return url.href
}

export function buildOptionsDialogUrl(
	baseUrl: string,
	linkUrl: string,
	referrer?: string
): string {
	const url = new URL(baseUrl)
	const params = new URLSearchParams({ url: linkUrl })
	if (isValidProtocolURL(referrer)) {
		params.set('referrer', referrer!)
	}
	url.search = params.toString()
	return url.href
}

export async function handleWebpageMenuAction(
	action: WebpageMenuAction | string,
	info: WebpageMenuClickInfo,
	tab: WebpageMenuTabInfo | undefined,
	deps: Pick<WebpageMenuDeps, 'openPanelIn' | 'openPopupWindow' | 'createTask' | 'getURL'>
): Promise<WebpageMenuOutcome> {
	if (!isWebpageMenuAction(action)) {
		return { outcome: 'ignored-action' }
	}
	if (action === 'manager') {
		await deps.openPanelIn('tab')
		return { outcome: 'manager' }
	}
	if (info.selectionText !== undefined) {
		const mode: TaskFormSubmissionMode = action === 'paused' ? 'paused' : 'download'
		const url = buildSelectedLinksDialogUrl(
			deps.getURL('/dialog/create.html'),
			mode,
			tab?.id
		)
		await deps.openPopupWindow(url)
		return { outcome: 'selection-dialog', url, mode }
	}
	if (!isValidProtocolURL(info.linkUrl)) {
		return { outcome: 'ignored-unsupported-link' }
	}

	const linkUrl = info.linkUrl!
	const referrer = isValidProtocolURL(tab?.url) ? tab!.url : undefined
	if (action === 'options') {
		const url = buildOptionsDialogUrl(deps.getURL('/dialog/edit.html'), linkUrl, referrer)
		await deps.openPopupWindow(url)
		return { outcome: 'options-dialog', url }
	}

	const taskData: TaskData = {
		...TaskData.default(),
		url: linkUrl,
		...(referrer ? { referrer } : {}),
		...(action === 'paused' ? { state: 'paused' as const } : {}),
	}
	const task = await deps.createTask(taskData)
	if (task && typeof task === 'object' && 'outcome' in task) {
		const result = task as { outcome: string; error?: string }
		if (result.outcome === 'duplicate') return { outcome: 'task-duplicate' }
		if (result.outcome === 'failed')
			return { outcome: 'task-failed', error: result.error || 'Task creation failed' }
	}
	return { outcome: 'task-created', task }
}

export async function updateWebpageMenuForShown(
	info: Pick<OnShownData, 'menuIds' | 'linkUrl' | 'selectionText'>,
	menus: Pick<WebpageMenuDeps['menus'], 'update' | 'refresh'>
) {
	if (!Array.isArray(info.menuIds) || !info.menuIds.includes(WEBPAGE_MENU_IDS.parent)) return
	const canDownload = info.selectionText !== undefined || isValidProtocolURL(info.linkUrl)
	await Promise.all([
		menus.update(WEBPAGE_MENU_IDS.download, { enabled: canDownload }),
		menus.update(WEBPAGE_MENU_IDS.paused, { enabled: canDownload }),
		menus.update(WEBPAGE_MENU_IDS.options, { enabled: canDownload }),
		menus.update(WEBPAGE_MENU_IDS.manager, { enabled: true }),
	])
	await menus.refresh?.()
}

export function setupWebpageContextMenu(deps: WebpageMenuDeps) {
	const labels = deps.labels ?? {
		title: M.contextMenuTitle,
		download: M.contextMenuDownloadNow,
		paused: M.addPaused,
		options: M.contextMenuDownloadOptions,
		manager: M.contextMenuOpenManager,
	}

	const parentId = deps.menus.create({
		id: WEBPAGE_MENU_IDS.parent,
		title: labels.title,
		contexts: WEBPAGE_MENU_CONTEXTS,
		documentUrlPatterns: WEBPAGE_MENU_DOCUMENT_PATTERNS,
		visible: false,
	})

	const makeClickHandler = (action: WebpageMenuAction) =>
		(info: OnClickData, tab?: browser.tabs.Tab) => {
			void handleWebpageMenuAction(action, info, tab, deps).catch(err => {
				console.error(`Webpage menu action "${action}" failed:`, err)
			})
		}

	const childItems: Parameters<typeof browser.menus.create>[0][] = [
		{
			id: WEBPAGE_MENU_IDS.download,
			parentId,
			title: labels.download,
			contexts: WEBPAGE_MENU_CONTEXTS,
			documentUrlPatterns: WEBPAGE_MENU_DOCUMENT_PATTERNS,
			onclick: makeClickHandler('download'),
		},
		{
			id: WEBPAGE_MENU_IDS.paused,
			parentId,
			title: labels.paused,
			contexts: WEBPAGE_MENU_CONTEXTS,
			documentUrlPatterns: WEBPAGE_MENU_DOCUMENT_PATTERNS,
			onclick: makeClickHandler('paused'),
		},
		{
			id: WEBPAGE_MENU_IDS.options,
			parentId,
			title: labels.options,
			contexts: WEBPAGE_MENU_CONTEXTS,
			documentUrlPatterns: WEBPAGE_MENU_DOCUMENT_PATTERNS,
			onclick: makeClickHandler('options'),
		},
		{
			id: WEBPAGE_MENU_IDS.separator,
			parentId,
			type: 'separator',
			contexts: WEBPAGE_MENU_CONTEXTS,
			documentUrlPatterns: WEBPAGE_MENU_DOCUMENT_PATTERNS,
		},
		{
			id: WEBPAGE_MENU_IDS.manager,
			parentId,
			title: labels.manager,
			contexts: WEBPAGE_MENU_CONTEXTS,
			documentUrlPatterns: WEBPAGE_MENU_DOCUMENT_PATTERNS,
			onclick: makeClickHandler('manager'),
		},
	]

	const childIds = childItems.map(item => deps.menus.create(item))

	deps.listenVisibility(value => {
		void deps.menus.update(parentId, { visible: Boolean(value) })
	})

	deps.menus.onShown?.addListener(info => {
		void updateWebpageMenuForShown(info, deps.menus)
	})

	return { parentId, childIds }
}
