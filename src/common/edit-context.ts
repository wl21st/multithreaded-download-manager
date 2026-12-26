import { backgroundRemote, getPlatformOS } from "./common.js";
import { remoteSettings, Settings } from "./settings.js";
import type { FilenameOS } from "./filename-sanitize.js";

export interface EditFallbackContext {
	settings: Settings
	os: FilenameOS
	fallbackEncoding: string
}

export async function loadEditFallbackContext(keys: (keyof Settings)[]): Promise<EditFallbackContext> {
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
