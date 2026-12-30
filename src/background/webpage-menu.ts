import { isValidProtocolURL } from "../common/common.js";
import { normalizeWebpageContextMenuType, WebpageContextMenuType } from "../common/settings.js";
import { describeDuplicateReasons } from "../common/duplicate-report.js";
import { TaskAdmissionOptions, TaskCreationResult, TaskData } from "../common/task-data.js";
import { TaskFormSubmissionMode } from "../dialog/task-form.js";
import { M } from "../util/webext/i18n.js";

export const WEBPAGE_MENU_IDS = {
	topLevel: 'link-context-menu-top-level',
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
	filenameTemplate?: string
	ignoreHistory?: boolean
}

export interface WebpageMenuTabInfo {
	id?: number
	url?: string
	title?: string
}

export interface WebpageMenuDeps {
	openPanelIn: (position: 'tab' | 'window' | 'sidebar') => Promise<unknown>
	openPopupWindow: (url: string) => Promise<unknown>
	createTask: (data: Readonly<TaskData>, options?: TaskAdmissionOptions) => Promise<TaskCreationResult>
	getURL: (path: string) => string
	listenVisibility: (fn: (value?: boolean) => void) => unknown
	listenMenuType?: (fn: (value?: WebpageContextMenuType | string) => void) => unknown
	initialVisible?: boolean
	initialMenuType?: WebpageContextMenuType | string
	menus: {
		create: typeof browser.menus.create
		update: typeof browser.menus.update
		remove?: typeof browser.menus.remove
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
		topLevelPrefix?: (actionLabel: string) => string
	}
}

export type WebpageMenuOutcome =
	| { outcome: 'ignored-action' }
	| { outcome: 'manager' }
	| { outcome: 'selection-dialog'; url: string; mode: TaskFormSubmissionMode }
	| { outcome: 'ignored-unsupported-link' }
	| { outcome: 'options-dialog'; url: string }
	| { outcome: 'task-created'; task: unknown }
	| { outcome: 'task-created-history-override'; task: unknown }
	| { outcome: 'task-duplicate'; reasons: string[] }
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
	referrer?: string,
	tabTitle?: string,
	ignoreHistory?: boolean,
): string {
	const url = new URL(baseUrl)
	const params = new URLSearchParams({ url: linkUrl })
	if (isValidProtocolURL(referrer)) {
		params.set('referrer', referrer!)
	}
	const normalizedTitle = (tabTitle || '').trim()
	if (normalizedTitle) {
		params.set('tabTitle', normalizedTitle)
	}
	if (ignoreHistory) {
		params.set('ignoreHistory', '1')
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
	const tabTitle = (tab?.title || '').trim() || undefined
	if (action === 'options') {
		const url = buildOptionsDialogUrl(
			deps.getURL('/dialog/edit.html'),
			linkUrl,
			referrer,
			tabTitle,
			info.ignoreHistory === true,
		)
		await deps.openPopupWindow(url)
		return { outcome: 'options-dialog', url }
	}

	const taskData: TaskData = {
		...TaskData.default(),
		url: linkUrl,
		...(referrer ? { referrer } : {}),
		...(tabTitle ? { tabTitle } : {}),
		...(info.filenameTemplate ? { filenameTemplate: info.filenameTemplate } : {}),
		...(action === 'paused' ? { state: 'paused' as const } : {}),
	}
	const task = info.ignoreHistory === true
		? await deps.createTask(taskData, { ignoreHistory: true })
		: await deps.createTask(taskData)
	if (task.outcome === 'duplicate') return { outcome: 'task-duplicate', reasons: describeDuplicateReasons(task.reasons) }
	if (task.outcome === 'failed')
		return { outcome: 'task-failed', error: task.error || 'Task creation failed' }
	if (task.outcome === 'created' && task.historyOverridden)
		return { outcome: 'task-created-history-override', task }
	return { outcome: 'task-created', task }
}

export function getTopLevelWebpageMenuAction(
	menuType: Exclude<WebpageContextMenuType, 'submenu'>
): Exclude<WebpageMenuAction, 'manager'> {
	if (menuType === 'addPaused') return 'paused'
	if (menuType === 'askForOptions') return 'options'
	return 'download'
}

export async function updateWebpageMenuForShown(
	info: Pick<OnShownData, 'menuIds' | 'linkUrl' | 'selectionText'>,
	menus: Pick<WebpageMenuDeps['menus'], 'update' | 'refresh'>
) {
	if (!Array.isArray(info.menuIds)) return
	const hasTopLevel = info.menuIds.includes(WEBPAGE_MENU_IDS.topLevel)
	const hasParent = info.menuIds.includes(WEBPAGE_MENU_IDS.parent)
	if (!hasTopLevel && !hasParent) return

	const canDownload = info.selectionText !== undefined || isValidProtocolURL(info.linkUrl)
	const updates: Promise<unknown>[] = []
	if (hasTopLevel) {
		updates.push(menus.update(WEBPAGE_MENU_IDS.topLevel, { enabled: canDownload }))
	}
	if (hasParent) {
		updates.push(
			menus.update(WEBPAGE_MENU_IDS.download, { enabled: canDownload }),
			menus.update(WEBPAGE_MENU_IDS.paused, { enabled: canDownload }),
			menus.update(WEBPAGE_MENU_IDS.options, { enabled: canDownload }),
			menus.update(WEBPAGE_MENU_IDS.manager, { enabled: true }),
		)
	}
	await Promise.all(updates)
	await menus.refresh?.()
}

export function setupWebpageContextMenu(deps: WebpageMenuDeps) {
	const labels = deps.labels ?? {
		title: M.contextMenuTitle,
		download: M.contextMenuDownloadNow,
		paused: M.addPaused,
		options: M.contextMenuDownloadOptions,
		manager: M.contextMenuOpenManager,
		topLevelPrefix: (actionLabel: string) => M('contextMenuTopLevel', actionLabel) || `MDM: ${actionLabel}`,
	}
	const formatTopLevel = labels.topLevelPrefix ?? ((actionLabel: string) => `MDM: ${actionLabel}`)

	const makeClickHandler = (action: WebpageMenuAction) =>
		(info: OnClickData, tab?: browser.tabs.Tab) => {
			void handleWebpageMenuAction(action, info, tab, deps).catch(err => {
				console.error(`Webpage menu action "${action}" failed:`, err)
			})
		}

	let visible = Boolean(deps.initialVisible)
	let currentType = normalizeWebpageContextMenuType(deps.initialMenuType)
	let desiredType = currentType
	let activeRootId: string | number | undefined
	let activeIds: (string | number)[] = []
	let lastChildIds: (string | number)[] = []
	let pendingRebuild: Promise<void> | null = null
	let rebuilding = false

	const createSubmenuItems = (isVisible: boolean) => {
		const parentId = deps.menus.create({
			id: WEBPAGE_MENU_IDS.parent,
			title: labels.title,
			contexts: WEBPAGE_MENU_CONTEXTS,
			documentUrlPatterns: WEBPAGE_MENU_DOCUMENT_PATTERNS,
			visible: isVisible,
		})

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
		return {
			rootId: parentId,
			allIds: [parentId, ...childIds],
			childIds,
		}
	}

	const createTopLevelItem = (
		menuType: Exclude<WebpageContextMenuType, 'submenu'>,
		isVisible: boolean
	) => {
		const action = getTopLevelWebpageMenuAction(menuType)
		const actionLabel =
			menuType === 'addPaused' ? labels.paused :
				menuType === 'askForOptions' ? labels.options :
					labels.download
		const topLevelId = deps.menus.create({
			id: WEBPAGE_MENU_IDS.topLevel,
			title: formatTopLevel(actionLabel),
			contexts: WEBPAGE_MENU_CONTEXTS,
			documentUrlPatterns: WEBPAGE_MENU_DOCUMENT_PATTERNS,
			visible: isVisible,
			onclick: makeClickHandler(action),
		})
		return {
			rootId: topLevelId,
			allIds: [topLevelId],
			childIds: [] as (string | number)[],
		}
	}

	const registerForType = (menuType: WebpageContextMenuType) => {
		const created = menuType === 'submenu'
			? createSubmenuItems(visible)
			: createTopLevelItem(menuType, visible)
		activeRootId = created.rootId
		activeIds = created.allIds
		lastChildIds = created.childIds
		currentType = menuType
	}

	registerForType(currentType)

	deps.listenVisibility(value => {
		visible = Boolean(value)
		if (activeRootId !== undefined) {
			void deps.menus.update(activeRootId, { visible })
		}
	})

	deps.listenMenuType?.(value => {
		desiredType = normalizeWebpageContextMenuType(value)
		if (rebuilding || currentType === desiredType) return

		rebuilding = true
		pendingRebuild = (async () => {
			try {
				while (currentType !== desiredType) {
					const targetType = desiredType
					const idsToRemove = [...activeIds].reverse()
					activeIds = []
					activeRootId = undefined
					lastChildIds = []
					if (idsToRemove.length && deps.menus.remove) {
						await Promise.all(
							idsToRemove.map(id => Promise.resolve(deps.menus.remove!(id)).catch(() => { }))
						)
					}
					registerForType(targetType)
				}
			} finally {
				rebuilding = false
			}
		})()
	})

	deps.menus.onShown?.addListener(info => {
		void updateWebpageMenuForShown(info, deps.menus)
	})

	return {
		get rootId() { return activeRootId },
		get parentId() { return currentType === 'submenu' ? activeRootId : undefined },
		get childIds() { return lastChildIds },
		whenIdle: () => pendingRebuild ?? Promise.resolve(),
	}
}
