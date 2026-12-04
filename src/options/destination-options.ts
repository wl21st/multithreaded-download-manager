import { DestinationMode } from "../common/settings.js";

export interface DestinationFormConfig {
	destinationMode: DestinationMode
	destinationPath: string
	destinationSubfolder: string
}

export interface DestinationOptionsBridge {
	getHelperStatus(): Promise<{ available: boolean; protocolVersion?: number; pid?: number; code?: string; error?: string }>
	resolveDestinationPreview(): Promise<{ ok: boolean; path?: string; source?: string; code?: string; error?: string }>
	validateDestinationConfig(config: DestinationFormConfig): Promise<{
		ok: boolean
		rootPath?: string
		realRoot?: string
		promotedFromSubfolder?: boolean
		freeBytes?: number
		code?: string
		error?: string
	}>
	pickDestinationFolder(initialPath?: string): Promise<{ ok: boolean; cancelled?: boolean; path?: string; code?: string; error?: string }>
}

export interface DestinationUIState {
	helperAvailable: boolean
	helperMessage: string
	helperProtocolVersion?: number
	helperPid?: number
	systemDownloadsPath?: string
	systemDownloadsError?: string
	valid: boolean
	effectivePath?: string
	promotedFromSubfolder: boolean
	freeBytes?: number
	errorCode?: string
	errorMessage?: string
}

export async function evaluateDestinationUIState(
	config: DestinationFormConfig,
	bridge: DestinationOptionsBridge,
): Promise<DestinationUIState> {
	const helper = await bridge.getHelperStatus()
	if (!helper.available) {
		return {
			helperAvailable: false,
			helperMessage: helper.error || 'Helper unavailable',
			valid: false,
			promotedFromSubfolder: false,
			errorCode: helper.code || 'HELPER_UNAVAILABLE',
			errorMessage: helper.error || 'Native helper is unavailable.',
		}
	}

	let systemDownloadsPath: string | undefined
	let systemDownloadsError: string | undefined
	if (config.destinationMode === 'systemDownloads') {
		const preview = await bridge.resolveDestinationPreview()
		if (preview.ok && preview.path) {
			systemDownloadsPath = preview.path
		} else {
			systemDownloadsError = preview.error || 'Unable to resolve system Downloads folder.'
		}
	}

	const validation = await bridge.validateDestinationConfig(config)
	if (validation.ok) {
		return {
			helperAvailable: true,
			helperMessage: '',
			helperProtocolVersion: helper.protocolVersion,
			helperPid: helper.pid,
			systemDownloadsPath,
			systemDownloadsError,
			valid: true,
			effectivePath: validation.realRoot || validation.rootPath,
			promotedFromSubfolder: Boolean(validation.promotedFromSubfolder),
			freeBytes: validation.freeBytes,
		}
	}

	return {
		helperAvailable: true,
		helperMessage: '',
		helperProtocolVersion: helper.protocolVersion,
		helperPid: helper.pid,
		systemDownloadsPath,
		systemDownloadsError,
		valid: false,
		promotedFromSubfolder: false,
		errorCode: validation.code || 'IO_ERROR',
		errorMessage: validation.error || 'Destination validation failed.',
	}
}

export async function pickAndValidateDestinationFolder(
	currentPath: string,
	destinationSubfolder: string,
	bridge: DestinationOptionsBridge,
) {
	const picked = await bridge.pickDestinationFolder(currentPath || undefined)
	if (!picked.ok) {
		return {
			picked: false as const,
			cancelled: false as const,
			errorCode: picked.code,
			errorMessage: picked.error || 'Folder picker failed.',
		}
	}
	if (picked.cancelled || !picked.path) {
		return {
			picked: false as const,
			cancelled: true as const,
		}
	}

	const validation = await bridge.validateDestinationConfig({
		destinationMode: 'explicitFolder',
		destinationPath: picked.path,
		destinationSubfolder,
	})
	return {
		picked: true as const,
		cancelled: false as const,
		selectedPath: picked.path,
		valid: validation.ok,
		effectivePath: validation.realRoot || validation.rootPath,
		promotedFromSubfolder: Boolean(validation.promotedFromSubfolder),
		errorCode: validation.code,
		errorMessage: validation.error,
	}
}
