import { cryptoRandomString } from "../common/common.js";
import { DestinationMode } from "../common/settings.js";
import { TaskDestination } from "../common/task-data.js";
import {
	NativeHostClient,
	NativeHostError,
	ValidateDestinationResult,
	nativeHostClient,
} from "./native-host-client.js";
import { S } from "./settings.js";

export interface DestinationConfig {
	destinationMode: DestinationMode
	destinationPath?: string
	destinationSubfolder?: string
}

export function hasInvalidPathChars(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i)
		if (code === 0) return true
		if (code >= 0xD800 && code <= 0xDBFF) {
			if (i + 1 >= value.length) return true
			const next = value.charCodeAt(i + 1)
			if (next < 0xDC00 || next > 0xDFFF) return true
			i++
		} else if (code >= 0xDC00 && code <= 0xDFFF) {
			return true
		}
	}
	return false
}

export function generateTaskUuid(taskId: number): string {
	return `task-${taskId}-${cryptoRandomString(12)}`
}

export async function validateDestinationConfig(
	config: DestinationConfig,
	client: NativeHostClient = nativeHostClient,
): Promise<ValidateDestinationResult> {
	const mode = config.destinationMode || 'systemDownloads'
	const rawPath = (config.destinationPath || '').trim()
	const rawSub = (config.destinationSubfolder || '').trim()

	if (hasInvalidPathChars(rawPath) || hasInvalidPathChars(rawSub)) {
		throw new NativeHostError('FILENAME_INVALID', 'Destination path contains invalid NUL or lone surrogate characters.')
	}
	if (mode === 'explicitFolder' && !rawPath) {
		throw new NativeHostError('FILENAME_INVALID', 'Explicit destination folder path must not be empty.')
	}

	return await client.validateDestination({
		destinationMode: mode,
		destinationPath: rawPath,
		destinationSubfolder: rawSub,
	})
}

export function resolveGlobalDestination(client: NativeHostClient = nativeHostClient) {
	return validateDestinationConfig({
		destinationMode: S.destinationMode,
		destinationPath: S.destinationPath,
		destinationSubfolder: S.destinationSubfolder,
	}, client)
}

export function validateExistingTaskDestination(
	destination: TaskDestination,
	client: NativeHostClient = nativeHostClient,
) {
	return client.validateDestination({
		destinationMode: 'explicitFolder',
		destinationPath: destination.rootPath,
		destinationSubfolder: '',
	})
}

export function createTaskDestinationSnapshot(
	taskId: number,
	validated: ValidateDestinationResult,
	subfolder?: string,
): TaskDestination {
	const taskUuid = generateTaskUuid(taskId)
	const trimmedSub = (subfolder || '').trim()
	return {
		mode: validated.mode,
		baseRoot: validated.baseRoot,
		rootPath: validated.rootPath,
		realRoot: validated.realRoot,
		subfolder: validated.promotedFromSubfolder ? undefined : (trimmedSub || undefined),
		promotedFromSubfolder: validated.promotedFromSubfolder,
		deviceId: validated.deviceId,
		taskUuid,
		partialRelPath: `.mdm-partial/${taskUuid}.part`,
		metaRelPath: `.mdm-partial/${taskUuid}.meta.json`,
	}
}

export function resolveSystemDownloadsPreview(client: NativeHostClient = nativeHostClient) {
	return client.resolveSystemDownloads()
}

export function pickExplicitFolder(initialPath?: string, client: NativeHostClient = nativeHostClient) {
	return client.pickFolder(initialPath)
}
