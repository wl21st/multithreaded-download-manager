import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = fs.existsSync(path.resolve(__dirname, '../../native-host/install.mjs'))
	? path.resolve(__dirname, '../..')
	: path.resolve(__dirname, '../../..')

async function loadInstaller() {
	return await import(pathToFileURL(path.join(REPO_ROOT, 'native-host/install.mjs')).href)
}

describe('native-host installer CLI', () => {
	const tempDirs: string[] = []
	function mkTmp(prefix = 'mdm-install-') {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
		tempDirs.push(dir)
		return dir
	}

	afterEach(() => {
		while (tempDirs.length) {
			fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
		}
	})

	it('resolves per-user manifest directories for macOS, Linux, and Windows', async () => {
		const { getDefaultManifestDir } = await loadInstaller()
		assert.equal(
			getDefaultManifestDir('darwin', {}, '/Users/alice'),
			'/Users/alice/Library/Application Support/Mozilla/NativeMessagingHosts'
		)
		assert.equal(
			getDefaultManifestDir('linux', {}, '/home/alice'),
			'/home/alice/.mozilla/native-messaging-hosts'
		)
		assert.equal(
			getDefaultManifestDir('win32', { APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming' }, 'C:\\Users\\Alice'),
			'C:\\Users\\Alice\\AppData\\Roaming\\Mozilla\\NativeMessagingHosts'
		)
	})

	it('installs launcher + manifest, runs live --verify handshake with minimal PATH, and uninstalls cleanly', async () => {
		const { installNativeHost, verifyNativeHost, uninstallNativeHost } = await loadInstaller()
		const manifestDir = mkTmp('mdm-manifest-')

		const installed = await installNativeHost({ manifestDir })
		assert.equal(fs.existsSync(installed.manifestPath), true)
		assert.equal(fs.existsSync(installed.launcherPath), true)

		const manifest = JSON.parse(fs.readFileSync(installed.manifestPath, 'utf-8'))
		assert.equal(manifest.name, 'multithreaded_download_manager_host')
		assert.equal(manifest.type, 'stdio')
		assert.equal(manifest.path, installed.launcherPath)
		assert.deepEqual(manifest.allowed_extensions, ['{832f2e61-eeb8-427e-9d2c-fb2f31460026}'])
		const manifestCson = fs.readFileSync(path.join(REPO_ROOT, 'src/manifest.cson'), 'utf-8')
		assert.ok(manifestCson.includes(`id: '${manifest.allowed_extensions[0]}'`))

		const launcherText = fs.readFileSync(installed.launcherPath, 'utf-8')
		assert.ok(launcherText.includes('host.mjs'))

		const verified = await verifyNativeHost({ manifestDir })
		assert.equal(verified.verified, true)
		assert.equal(verified.ping.protocolVersion, 1)

		const uninstalled = await uninstallNativeHost({ manifestDir })
		assert.equal(fs.existsSync(installed.manifestPath), false)
		assert.equal(fs.existsSync(installed.launcherPath), false)
		assert.equal(uninstalled.removed.length, 2)
	})

	it('registers and removes HKCU registry entry when installing/uninstalling for Windows', async () => {
		const { installNativeHost, uninstallNativeHost, WINDOWS_REGISTRY_KEY } = await loadInstaller()
		const manifestDir = mkTmp('mdm-win-manifest-')
		const regCalls: Array<{ cmd: string; args: string[] }> = []

		const execFile = async (cmd: string, args: string[]) => {
			regCalls.push({ cmd, args })
			return { stdout: '', stderr: '' }
		}

		const res = await installNativeHost(
			{ platform: 'win32', manifestDir, nodePath: 'C:\\Program Files\\nodejs\\node.exe' },
			{ execFile }
		)
		assert.equal(res.registryUpdated, true)
		assert.equal(regCalls[0].cmd, 'reg.exe')
		assert.deepEqual(regCalls[0].args.slice(0, 2), ['add', WINDOWS_REGISTRY_KEY])

		const uninst = await uninstallNativeHost({ platform: 'win32', manifestDir }, { execFile })
		assert.equal(uninst.registryDeleted, true)
		assert.deepEqual(regCalls[1].args.slice(0, 2), ['delete', WINDOWS_REGISTRY_KEY])
	})
})
