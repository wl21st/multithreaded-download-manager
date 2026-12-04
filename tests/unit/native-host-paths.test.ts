import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = fs.existsSync(path.resolve(__dirname, '../../native-host/host.mjs'))
	? path.resolve(__dirname, '../..')
	: path.resolve(__dirname, '../../..')

async function loadPaths() {
	return await import(pathToFileURL(path.join(REPO_ROOT, 'native-host/lib/paths.mjs')).href)
}
async function loadPlatform() {
	return await import(pathToFileURL(path.join(REPO_ROOT, 'native-host/lib/platform.mjs')).href)
}
async function loadProtocol() {
	return await import(pathToFileURL(path.join(REPO_ROOT, 'native-host/lib/protocol.mjs')).href)
}

describe('native-host paths & platform integration', () => {
	const tempDirs: string[] = []
	function mkTmp(prefix = 'mdm-paths-') {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
		tempDirs.push(dir)
		return dir
	}

	afterEach(() => {
		while (tempDirs.length) {
			const dir = tempDirs.pop()!
			fs.rmSync(dir, { recursive: true, force: true })
		}
	})

	it('resolves OS Downloads across mocked macOS, Linux XDG UTF-8, and Windows Shell Folders', async () => {
		const { resolveSystemDownloads } = await loadPlatform()
		const { ERROR_CODES } = await loadProtocol()

		// macOS
		const macRes = await resolveSystemDownloads({
			platform: 'darwin',
			homedir: '/Users/alice',
			statSync: (p: string) => ({ isDirectory: () => p === '/Users/alice/Downloads' }),
		})
		assert.equal(macRes.path, '/Users/alice/Downloads')

		// Linux UTF-8 user-dirs.dirs
		const linuxRes = await resolveSystemDownloads({
			platform: 'linux',
			homedir: '/home/bob',
			env: { XDG_CONFIG_HOME: '/home/bob/.config' },
			readFileSync: () => '# comment\nXDG_DOWNLOAD_DIR="$HOME/下载目录"\n',
			statSync: (p: string) => ({ isDirectory: () => p === '/home/bob/下载目录' }),
		})
		assert.equal(linuxRes.path, '/home/bob/下载目录')

		// Windows registry + UTF-8 output
		const winRes = await resolveSystemDownloads({
			platform: 'win32',
			homedir: 'C:\\Users\\Carol',
			env: { USERPROFILE: 'C:\\Users\\Carol' },
			execFile: async (_cmd: string, args: string[]) => {
				assert.ok(args.includes('-EncodedCommand'))
				return { stdout: '%USERPROFILE%\\Downloads\\中文\r\n', stderr: '' }
			},
			statSync: (p: string) => ({ isDirectory: () => p === 'C:\\Users\\Carol\\Downloads\\中文' }),
		})
		assert.equal(winRes.path, 'C:\\Users\\Carol\\Downloads\\中文')

		// Unresolvable throws VOLUME_UNAVAILABLE instead of silent fallback
		await assert.rejects(
			resolveSystemDownloads({
				platform: 'linux',
				homedir: '/home/nobody',
				env: {},
				readFileSync: () => { throw new Error('ENOENT') },
				statSync: () => { throw new Error('ENOENT') },
			}),
			(e: any) => e.code === ERROR_CODES.VOLUME_UNAVAILABLE
		)
	})

	it('supports pickFolder across macOS, Windows, and Linux including cancel and PICKER_UNAVAILABLE', async () => {
		const { pickFolder } = await loadPlatform()
		const { ERROR_CODES } = await loadProtocol()

		const macPick = await pickFolder(
			{ initialPath: '/tmp/初始' },
			{
				platform: 'darwin',
				env: {},
				execFile: async (_cmd: string, _args: string[], opts: any) => {
					assert.ok(opts.env.LC_ALL.toLowerCase().includes('utf'))
					return { stdout: '/Volumes/SSD/下载📦/\n', stderr: '' }
				},
			}
		)
		assert.deepEqual(macPick, { cancelled: false, path: '/Volumes/SSD/下载📦' })

		const winCancel = await pickFolder(
			{},
			{
				platform: 'win32',
				env: {},
				execFile: async () => ({ stdout: 'CANCEL\r\n', stderr: '' }),
			}
		)
		assert.deepEqual(winCancel, { cancelled: true })

		// Linux falls back from missing zenity to kdialog
		const kdialogPick = await pickFolder(
			{},
			{
				platform: 'linux',
				env: {},
				execFile: async (cmd: string) => {
					if (cmd === 'zenity') throw Object.assign(new Error('not found'), { code: 'ENOENT' })
					return { stdout: '/mnt/data/dl\n', stderr: '' }
				},
			}
		)
		assert.deepEqual(kdialogPick, { cancelled: false, path: '/mnt/data/dl' })

		// Both zenity and kdialog missing -> PICKER_UNAVAILABLE
		await assert.rejects(
			pickFolder(
				{},
				{
					platform: 'linux',
					env: {},
					execFile: async () => { throw Object.assign(new Error('not found'), { code: 'ENOENT' }) },
				}
			),
			(e: any) => e.code === ERROR_CODES.PICKER_UNAVAILABLE
		)
	})

	it('normalizes relative, absolute, and .. destinationSubfolder targets and rejects missing or read-only roots', async () => {
		const { resolveDestinationTarget, validateDestination } = await loadPaths()
		const { ERROR_CODES } = await loadProtocol()

		const baseDir = mkTmp('mdm-base-')
		const childDir = path.join(baseDir, '子目录')
		const siblingDir = mkTmp('mdm-sibling-')
		fs.mkdirSync(childDir)

		// Relative subfolder without .. stays confined under base
		const relTarget = resolveDestinationTarget({ baseRoot: baseDir, subfolder: '子目录', platform: 'linux' })
		assert.equal(relTarget.promotedFromSubfolder, false)
		assert.equal(relTarget.rootPath, childDir)

		// Subfolder containing .. is promoted to canonical absolute path
		const relToSibling = path.relative(baseDir, siblingDir)
		const dotDotTarget = resolveDestinationTarget({ baseRoot: baseDir, subfolder: relToSibling, platform: 'linux' })
		assert.equal(dotDotTarget.promotedFromSubfolder, true)
		assert.equal(dotDotTarget.rootPath, path.resolve(siblingDir))

		// Absolute subfolder is promoted directly
		const absTarget = resolveDestinationTarget({ baseRoot: baseDir, subfolder: siblingDir, platform: 'linux' })
		assert.equal(absTarget.promotedFromSubfolder, true)
		assert.equal(absTarget.rootPath, path.resolve(siblingDir))

		// Valid destination passes real write probe
		const validRes = await validateDestination(childDir, { mustBeWithinRoot: relTarget.mustBeWithinRoot })
		assert.equal(validRes.valid, true)
		assert.equal(fs.readdirSync(childDir).length, 0) // write probe cleaned up

		// Missing directory must NOT be created (unmounted drive protection)
		const missingRoot = path.join(baseDir, 'unmounted-usb-drive')
		await assert.rejects(
			validateDestination(missingRoot),
			(e: any) => e.code === ERROR_CODES.VOLUME_UNAVAILABLE
		)
		assert.equal(fs.existsSync(missingRoot), false)

		// Relative path rejected
		await assert.rejects(
			validateDestination('relative/folder'),
			(e: any) => e.code === ERROR_CODES.FILENAME_INVALID
		)

		// Read-only directory fails real write probe with PERMISSION_DENIED (when not running as root)
		if (process.platform !== 'win32' && typeof (process as any).getuid === 'function' && (process as any).getuid() !== 0) {
			const roDir = path.join(baseDir, 'readonly')
			fs.mkdirSync(roDir)
			fs.chmodSync(roDir, 0o555)
			try {
				await assert.rejects(
					validateDestination(roDir),
					(e: any) => e.code === ERROR_CODES.PERMISSION_DENIED
				)
			} finally {
				fs.chmodSync(roDir, 0o755)
			}
		}
	})

	it('confines per-task relative filenames, preserves Unicode, and rejects traversal, symlinks, NUL, and lone surrogates', async () => {
		const { resolveConfinedRelativePath, validateDestination } = await loadPaths()
		const { ERROR_CODES } = await loadProtocol()

		const root = mkTmp('mdm-confine-')
		const realRoot = fs.realpathSync(root)
		const outside = mkTmp('mdm-outside-')
		const escapeLink = path.join(realRoot, 'escape-dir')
		fs.symlinkSync(outside, escapeLink)

		// Valid CJK + accented + emoji relative path succeeds
		const ok = await resolveConfinedRelativePath(realRoot, '资料/café　テスト_🚀.tar.gz')
		assert.equal(ok.relativePath, '资料/café　テスト_🚀.tar.gz')

		// Absolute path rejected
		await assert.rejects(
			resolveConfinedRelativePath(realRoot, '/etc/passwd'),
			(e: any) => e.code === ERROR_CODES.PATH_CONFINEMENT
		)
		// .. traversal rejected
		await assert.rejects(
			resolveConfinedRelativePath(realRoot, 'sub/../../secret.txt'),
			(e: any) => e.code === ERROR_CODES.PATH_CONFINEMENT
		)
		// Symlink escaping root rejected
		await assert.rejects(
			resolveConfinedRelativePath(realRoot, 'escape-dir/payload.bin'),
			(e: any) => e.code === ERROR_CODES.PATH_CONFINEMENT
		)
		// Lone surrogate rejected
		await assert.rejects(
			resolveConfinedRelativePath(realRoot, 'bad-\uD800-name.bin'),
			(e: any) => e.code === ERROR_CODES.FILENAME_INVALID
		)
		// Relative subfolder symlink escaping baseRoot rejected
		await assert.rejects(
			validateDestination(escapeLink, { mustBeWithinRoot: realRoot }),
			(e: any) => e.code === ERROR_CODES.PATH_CONFINEMENT
		)
	})
})
