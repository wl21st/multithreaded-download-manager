import { mergeInitData } from "../util/util.js";
import { RemoteSettings } from "../util/webext/settings.js";
import { DEFAULT_SIMULTANEOUS_TASKS, HostDownloadLimit } from "./queue-limits.js";

export const DEFAULT_FILENAME_TEMPLATE = '*name*'

export class NetworkOptions {
	maxThreads = 4
	minChunkSize = 1024 // KiB
	maxRetries: number | '' = 5
}
export const NETWORK_OPTIONS_KEYS =
	Object.keys(new NetworkOptions) as (keyof NetworkOptions)[]

export const EDIT_DIALOG_SETTINGS_KEYS = [
	'showAddPaused',
	'maxThreads',
	'minChunkSize',
	'maxRetries',
	'rememberLastNetworkOptions',
	'filenameTemplate',
	'filenameMissingTitleMode',
	'legacyFilenameDetectURLEncoded',
	'legacyFilenameDetectNonStandardURLEncoded',
	'legacyFilenameEncoding',
	'monitorDownloadShowBuiltinActions',
] as const

export const logLevels = ['info', 'warning', 'error'] as const
export type LogLevel = (typeof logLevels)[number]

export type StorageAPIOption = 'DirectFile' | 'MutableFile' | 'SegmentedFile'
export type DestinationMode = 'systemDownloads' | 'explicitFolder'
export type FilenameMissingTitleMode = 'strip' | 'empty'

export const WEBPAGE_CONTEXT_MENU_TYPES = [
	'downloadDirectly',
	'addPaused',
	'askForOptions',
	'submenu',
] as const
export type WebpageContextMenuType = (typeof WEBPAGE_CONTEXT_MENU_TYPES)[number]

export type PlainClickFilenameMode =
	| 'global'
	| 'default'
	| 'titlePrefix'
	| 'titleFolder'
	| 'hostFolder'
	| 'datePrefix'
	| 'dateFolder'

export function normalizeWebpageContextMenuType(value: unknown): WebpageContextMenuType {
	return typeof value === 'string' &&
		(WEBPAGE_CONTEXT_MENU_TYPES as readonly string[]).includes(value)
		? (value as WebpageContextMenuType)
		: 'downloadDirectly'
}

export class Settings extends mergeInitData(Object, { ...new NetworkOptions() }) {
	version = 0

	saveFileTo = 'systemDefault' as 'systemDefault' | 'downloadFolder' | 'alwaysAsk'
	destinationMode = 'systemDownloads' as DestinationMode
	destinationPath = ''
	destinationSubfolder = ''
	newTaskAtTop = true
	removeCompletedTasksOnStart = false
	removeFailedTasksOnStart = false
	cascadeBuiltinTask = true
	keepCompletedTasksContent = false
	normalizeRepeatedQueryUrls = true
	simultaneousTasks: number | '' = DEFAULT_SIMULTANEOUS_TASKS
	hostDownloadLimits: HostDownloadLimit[] = []
	monitorDownload = false
	monitorDownloadType = 'askForOptions' as 'downloadDirectly' | 'askForOptions'
	monitorDownloadMinSize = 1024 // KiB
	autoCloseBlankTab = true
	monitorLinksWithoutRange = false
	monitorPDFFiles = false
	monitorAudioFiles = false
	monitorVideoFiles = false
	playSoundOnAllCompleted = false
	showNotificationOnAllCompleted = false
	inhibitSleep = false

	theme = '' as '' | 'dark'
	customCSS = ''
	customCSSMigrated = false
	iconColor = 'default'
	iconColorCode = '#000000'
	iconColorAlpha = 100
	contextMenuIconColor = '' as '' | 'white'
	badgeType = 'number' as 'none' | 'number'
	hideBadgeZero = false
	iconClickAction = 'window' as 'default' | 'tab' | 'window' | 'sidebar'
	showTooltip = false
	skipConfirmDeleteFile = false
	skipConfirmRemoveTask = false
	windowPosition = 'parentCenter' as 'default' | 'parentCenter' | 'remember'
	windowSize = 'default' as 'default' | 'remember'
	showAddPaused = false
	shortenTabTitle = ''
	filenameSearchItems = ''
	addContextMenuToLink = true
	plainClickDownload = false
	plainClickFilenameMode = 'titlePrefix' as PlainClickFilenameMode
	optionClickDownload = false
	addContextMenuToLinkType = 'downloadDirectly' as WebpageContextMenuType
	showOptionsInDedicatedTab = false

	rememberLastNetworkOptions = false
	dynamicMinChunkSize = false
	connectionTimeout: number | '' = '' // s
	transferTimeout: number | '' = '' // s
	segmentsIntervalInit = 2 // s
	segmentsIntervalMax = 60 // s
	segmentsIntervalGrowFactor = 2.00
	segmentsIntervalGrowPerFiles = 1000

	legacyFilenameEncoding = ''
	legacyFilenameDetectUTF8 = true
	legacyFilenameDetectURLEncoded = true
	legacyFilenameDetectNonStandardURLEncoded = false
	useSiteHandlers = false
	connectionAPI: '' | 'Streams' | 'StreamFilter' = ''
	storageAPI: StorageAPIOption | '' = ''
	cacheMode: '' | RequestCache = ''
	monitorDownloadShowBuiltinActions = false
	openWindowIncognito = false
	dialogAlwaysOnTop = false
	panelWindowAlwaysOnTop = false
	logLevel = 'warning' as LogLevel

	removeAfterImport = true

	// taskOrder: number[] = [] // unused

	filenameTemplate = DEFAULT_FILENAME_TEMPLATE
	filenameMissingTitleMode = 'strip' as FilenameMissingTitleMode
	enableTaskSelection = true
	autoImportExtList: { id: string, name: string }[] = []
	firefox75WarningDismissed = false
}

export const remoteSettings = new RemoteSettings(new Settings)

export type EditDialogSettings = Pick<Settings, (typeof EDIT_DIALOG_SETTINGS_KEYS)[number]>