import { MultithreadedTaskData } from "../common/task-data.js";
import { sanitizeFilenamePath } from "../common/filename-sanitize.js";
import { abortError, isAbortError, ReportedError } from "../util/error.js";
import { M } from "../util/webext/i18n.js";
import { Sha1 } from "../lib/asmcrypto.js/hash/sha1/sha1.js";
import { Sha256 } from "../lib/asmcrypto.js/hash/sha256/sha256.js";
import { browserDownloadResult } from "./browser-download.js";
import { ChunkStorage } from "./chunk-storage.js";
import { DirectFileChunkStorage } from "./direct-chunk-storage.js";
import { fallbackFilename, filenameDiagnostic, hasMeaningfulFilename, isFilenameRejection } from "./filename.js";
import { platformOS } from "./filename-template.js";
import { isNativeHostError } from "./native-host-client.js";

export interface FilenameFallbackContext {
	readonly id: number
	readonly data: Pick<MultithreadedTaskData, 'filename' | 'originalFilename' | 'filenameMetadata' | 'checksum'>
	isRemoved(): boolean
	updateFilename(filename: string): void
	logWarning(message: string, details?: unknown): void
}

export async function runWithFilenameFallback<T>(
	context: FilenameFallbackContext,
	backend: string,
	execute: (candidate: string) => Promise<T>,
	options: {
		isRejection(error: unknown): boolean
		onUnexpectedError?(error: unknown): never
	},
): Promise<T> {
	let candidate = context.data.filename || `download-${context.id}`
	const original = context.data.originalFilename || candidate
	let fallbackUsed = false
	const meaningfulBase = candidate.split('/').pop()!.replace(/\.[^.]*$/, '')
	if (!hasMeaningfulFilename(meaningfulBase)) {
		candidate = fallbackFilename(candidate, context.id, platformOS, context.data.filenameMetadata?.fallbackName)
		fallbackUsed = true
		context.logWarning(M.i_filenameFallback)
	}
	const attempted = new Set<string>()
	while (!attempted.has(candidate) && attempted.size < 3) {
		attempted.add(candidate)
		context.updateFilename(candidate)
		try {
			return await execute(candidate)
		} catch (error: any) {
			if (context.isRemoved() || isAbortError(error)) throw error
			if (!options.isRejection(error)) {
				if (options.onUnexpectedError) options.onUnexpectedError(error)
				throw error
			}
			const diagnostic = {
				stage: 'final-export', backend,
				source: context.data.filenameMetadata?.source || 'template',
				encoding: context.data.filenameMetadata?.encoding || 'unicode',
				original: filenameDiagnostic(context.data.filenameMetadata?.name || original),
				rejected: filenameDiagnostic(candidate), attempt: attempted.size,
			}
			const repaired = sanitizeFilenamePath(original, platformOS)
			const useRepair = !fallbackUsed && !attempted.has(repaired)
			if (fallbackUsed || attempted.size >= 3)
				throw new ReportedError(M.e_filenameRejected, JSON.stringify(diagnostic))
			let next = repaired
			if (!useRepair) {
				next = fallbackFilename(candidate, context.id, platformOS, context.data.filenameMetadata?.fallbackName)
				if (attempted.has(next)) next = fallbackFilename(candidate, context.id, platformOS)
				fallbackUsed = true
			}
			if (attempted.has(next))
				throw new ReportedError(M.e_filenameRejected, JSON.stringify(diagnostic))
			context.logWarning(useRepair ? M.i_filenameRepair : M.i_filenameFallback,
				{ ...diagnostic, repair: filenameDiagnostic(next) })
			candidate = next
		}
	}
	throw new ReportedError(M.e_filenameRejected)
}

export function finalizeDirectFileWithFallback(
	context: FilenameFallbackContext,
	directStorage: DirectFileChunkStorage,
	totalSize: number,
) {
	return runWithFilenameFallback(
		context,
		`direct-disk/${platformOS}`,
		candidate => directStorage.finalizeToDisk({
			relativeTargetPath: candidate,
			expectedTotalSize: totalSize,
			checksum: context.data.checksum || undefined,
		}),
		{
			isRejection: error => isNativeHostError(error, 'FILENAME_INVALID') || isFilenameRejection(error),
		},
	)
}

export function exportFileWithFallback(
	context: FilenameFallbackContext,
	blobURL: string,
	saveAs: boolean | undefined,
	setActiveDownloadId: (id: number | undefined) => void,
) {
	return runWithFilenameFallback(
		context,
		`firefox-downloads/${platformOS}`,
		async candidate => {
			const id = (await browser.downloads.download({
				url: blobURL,
				filename: candidate,
				saveAs,
				conflictAction: 'uniquify',
			}))!
			if (context.isRemoved()) {
				await browser.downloads.cancel(id).catch(() => { })
				throw abortError()
			}
			setActiveDownloadId(id)
			try { await browserDownloadResult(id) }
			finally { setActiveDownloadId(undefined) }
			return id
		},
		{
			isRejection: error => isFilenameRejection(error),
			onUnexpectedError: () => {
				// Raw browser errors can contain URLs or credentials; do not log them.
				throw new ReportedError(M.e_saveRetained)
			},
		},
	)
}

export async function computeStorageChecksum(
	chunkStorage: ChunkStorage,
	currentSize: number,
	length: number,
	isAborted: () => boolean,
): Promise<string> {
	if (chunkStorage instanceof DirectFileChunkStorage) {
		const res = await chunkStorage.verifyHostChecksum(undefined, currentSize, length)
		return res.hex
	}
	const hash = new (length === 64 ? Sha256 : Sha1)
	for await (const v of chunkStorage.readSlices(currentSize)) {
		if (isAborted()) throw abortError()
		hash.process(new Uint8Array(v))
	}
	hash.finish()
	return [...hash.result!].map(v => v.toString(16).padStart(2, '0')).join('')
}

export async function verifyTaskChecksum(
	checksum: string | undefined,
	getChecksum: (length: number) => Promise<string>,
	logInfo: (message: string) => void,
): Promise<void> {
	if (!checksum) return
	const result = await getChecksum(checksum.length)
	logInfo(M('i_checksum', result, checksum))
	if (result.toLowerCase() !== checksum.toLowerCase())
		throw new ReportedError(M.e_checksumError)
}
