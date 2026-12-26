import { backgroundRemote, getPlatformOS } from "./common.js";
import { EditDialogSettings, remoteSettings, Settings } from "./settings.js";
import type { FilenameOS } from "./filename-sanitize.js";

export interface EditSuggestionInitData {
	settings: EditDialogSettings
	os: FilenameOS
	fallbackEncoding: string
}

export async function loadEditFallbackContext(keys: (keyof Settings)[]): Promise<EditSuggestionInitData> {
	const [settings, os] = await Promise.all([
		remoteSettings.load(keys).catch(() => new Settings()),
		getPlatformOS().catch(() => 'win' as const),
	])
	let fallbackEncoding = 'UTF-8'
	if (settings.legacyFilenameDetectNonStandardURLEncoded && !settings.legacyFilenameEncoding) {
		fallbackEncoding = await backgroundRemote.getFallbackEncoding().catch(() => 'UTF-8')
	}
	return { settings, os, fallbackEncoding }
}
