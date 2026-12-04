#!/usr/bin/env node
import { execFile as cbExecFile, spawn as cbSpawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import {
	ALLOWED_EXTENSION_ID,
	FrameDecoder,
	HOST_NAME,
	PROTOCOL_VERSION,
	encodeFrame,
} from './lib/protocol.mjs'

const defaultExecFile = promisify(cbExecFile)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_HOST_SCRIPT_PATH = path.resolve(__dirname, 'host.mjs')
export const WINDOWS_REGISTRY_KEY = `HKCU\\Software\\Mozilla\\NativeMessagingHosts\\${HOST_NAME}`

export function getDefaultManifestDir(platform = process.platform, env = process.env, homedir = os.homedir()) {
	if (platform === 'darwin') {
		return path.posix.join(homedir, 'Library', 'Application Support', 'Mozilla', 'NativeMessagingHosts')
	}
	if (platform === 'linux') {
		return path.posix.join(homedir, '.mozilla', 'native-messaging-hosts')
	}
	if (platform === 'win32') {
		const appData = env.APPDATA || path.win32.join(homedir, 'AppData', 'Roaming')
		return path.win32.join(appData, 'Mozilla', 'NativeMessagingHosts')
	}
	throw new Error(`Unsupported platform for Firefox Native Messaging: ${platform}`)
}

function shellEscapeSingle(value) {
	return `'${String(value).replace(/'/g, "'\\''")}'`
}

export function buildLauncherScript({ platform, nodePath, hostScriptPath }) {
	if (platform === 'win32') {
		return {
			filename: `${HOST_NAME}.cmd`,
			content: `@echo off\r\n"${nodePath}" "${hostScriptPath}" %*\r\n`,
			mode: 0o644,
		}
	}
	return {
		filename: `${HOST_NAME}.sh`,
		content: `#!/bin/sh\nexec ${shellEscapeSingle(nodePath)} ${shellEscapeSingle(hostScriptPath)} "$@"\n`,
		mode: 0o755,
	}
}

export function buildNativeManifest({ launcherPath }) {
	return {
		name: HOST_NAME,
		description: 'Multithreaded Download Manager direct-to-disk storage native host',
		path: launcherPath,
		type: 'stdio',
		allowed_extensions: [ALLOWED_EXTENSION_ID],
	}
}

export async function installNativeHost(options = {}, deps = {}) {
	const platform = options.platform ?? process.platform
	const env = deps.env ?? process.env
	const homedir = deps.homedir ?? os.homedir()
	const nodePath = options.nodePath ?? process.execPath
	const hostScriptPath = options.hostScriptPath ?? DEFAULT_HOST_SCRIPT_PATH
	const manifestDir = options.manifestDir ?? getDefaultManifestDir(platform, env, homedir)
	const execFile = deps.execFile ?? defaultExecFile
	const pathApi = platform === 'win32' ? path.win32 : path.posix

	if (!fs.existsSync(hostScriptPath)) {
		throw new Error(`Native host script not found at "${hostScriptPath}"`)
	}

	fs.mkdirSync(manifestDir, { recursive: true })

	const launcher = buildLauncherScript({ platform, nodePath, hostScriptPath })
	const launcherPath = pathApi.join(manifestDir, launcher.filename)
	fs.writeFileSync(launcherPath, launcher.content, 'utf8')
	if (platform !== 'win32') {
		fs.chmodSync(launcherPath, launcher.mode)
	}

	const manifestPath = pathApi.join(manifestDir, `${HOST_NAME}.json`)
	const manifest = buildNativeManifest({ launcherPath })
	fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8')

	let registryUpdated = false
	if (platform === 'win32' && !options.noRegistry) {
		await execFile('reg.exe', ['add', WINDOWS_REGISTRY_KEY, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f'], { env })
		registryUpdated = true
	}

	return {
		platform,
		manifestDir,
		manifestPath,
		launcherPath,
		registryKey: platform === 'win32' ? WINDOWS_REGISTRY_KEY : undefined,
		registryUpdated,
	}
}

export async function uninstallNativeHost(options = {}, deps = {}) {
	const platform = options.platform ?? process.platform
	const env = deps.env ?? process.env
	const homedir = deps.homedir ?? os.homedir()
	const manifestDir = options.manifestDir ?? getDefaultManifestDir(platform, env, homedir)
	const execFile = deps.execFile ?? defaultExecFile
	const pathApi = platform === 'win32' ? path.win32 : path.posix

	const manifestPath = pathApi.join(manifestDir, `${HOST_NAME}.json`)
	const launcherPath = pathApi.join(manifestDir, platform === 'win32' ? `${HOST_NAME}.cmd` : `${HOST_NAME}.sh`)

	const removed = []
	for (const p of [manifestPath, launcherPath]) {
		if (fs.existsSync(p)) {
			fs.rmSync(p, { force: true })
			removed.push(p)
		}
	}

	let registryDeleted = false
	if (platform === 'win32' && !options.noRegistry) {
		try {
			await execFile('reg.exe', ['delete', WINDOWS_REGISTRY_KEY, '/f'], { env })
			registryDeleted = true
		} catch {
			registryDeleted = false
		}
	}

	return {
		platform,
		manifestDir,
		removed,
		registryDeleted,
	}
}

export async function verifyNativeHost(options = {}, deps = {}) {
	const platform = options.platform ?? process.platform
	const env = deps.env ?? process.env
	const homedir = deps.homedir ?? os.homedir()
	const manifestDir = options.manifestDir ?? getDefaultManifestDir(platform, env, homedir)
	const spawnFn = deps.spawn ?? cbSpawn
	const pathApi = platform === 'win32' ? path.win32 : path.posix

	const manifestPath = pathApi.join(manifestDir, `${HOST_NAME}.json`)
	if (!fs.existsSync(manifestPath)) {
		throw new Error(`Native messaging manifest not found at "${manifestPath}"`)
	}
	const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
	if (manifest.name !== HOST_NAME || manifest.type !== 'stdio') {
		throw new Error(`Invalid manifest fields in "${manifestPath}"`)
	}
	if (!Array.isArray(manifest.allowed_extensions) || !manifest.allowed_extensions.includes(ALLOWED_EXTENSION_ID)) {
		throw new Error(`Manifest allowed_extensions does not include "${ALLOWED_EXTENSION_ID}"`)
	}
	if (!manifest.path || !fs.existsSync(manifest.path)) {
		throw new Error(`Configured host launcher path does not exist: "${manifest.path}"`)
	}

	// Spawn with minimal PATH (simulating GUI-launched Firefox) to verify absolute nodePath works.
	const minimalEnv = platform === 'win32'
		? { SystemRoot: env.SystemRoot || 'C:\\Windows', PATH: 'C:\\Windows\\System32' }
		: { HOME: homedir, PATH: '/usr/bin:/bin', LC_ALL: 'en_US.UTF-8' }

	const handshake = await new Promise((resolve, reject) => {
		const child = platform === 'win32'
			? spawnFn('cmd.exe', ['/d', '/c', manifest.path], { env: minimalEnv, stdio: ['pipe', 'pipe', 'pipe'] })
			: spawnFn(manifest.path, [], { env: minimalEnv, stdio: ['pipe', 'pipe', 'pipe'] })

		const decoder = new FrameDecoder()
		const stderrChunks = []
		let settled = false

		const timer = setTimeout(() => {
			if (settled) return
			settled = true
			child.kill()
			reject(new Error('Timed out waiting for native host ping response'))
		}, 5000)

		child.once('error', err => {
			if (settled) return
			settled = true
			clearTimeout(timer)
			reject(err)
		})

		child.stderr?.on('data', chunk => {
			stderrChunks.push(Buffer.from(chunk))
		})

		child.stdout?.on('data', chunk => {
			try {
				const msgs = decoder.push(chunk)
				if (!msgs.length || settled) return
				settled = true
				clearTimeout(timer)
				child.stdin.end()
				resolve(msgs[0])
			} catch (err) {
				if (settled) return
				settled = true
				clearTimeout(timer)
				child.kill()
				reject(err)
			}
		})

		child.once('close', code => {
			if (settled) return
			settled = true
			clearTimeout(timer)
			const stderrText = Buffer.concat(stderrChunks).toString('utf8').trim()
			reject(new Error(`Native host exited unexpectedly (code ${code})${stderrText ? `: ${stderrText}` : ''}`))
		})

		child.stdin.write(encodeFrame({
			protocolVersion: PROTOCOL_VERSION,
			reqId: 'verify-ping-1',
			command: 'ping',
			params: {},
		}))
	})

	if (!handshake || handshake.ok !== true || handshake.result?.protocolVersion !== PROTOCOL_VERSION) {
		throw new Error(`Unexpected ping response: ${JSON.stringify(handshake)}`)
	}

	return {
		verified: true,
		manifestPath,
		launcherPath: manifest.path,
		ping: handshake.result,
	}
}

function parseCliArgs(argv) {
	const parsed = {
		action: undefined,
		manifestDir: undefined,
		platform: undefined,
		noRegistry: false,
	}
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i]
		if (arg === '--install') parsed.action = 'install'
		else if (arg === '--uninstall') parsed.action = 'uninstall'
		else if (arg === '--verify') parsed.action = 'verify'
		else if (arg === '--no-registry') parsed.noRegistry = true
		else if (arg === '--manifest-dir') parsed.manifestDir = argv[++i]
		else if (arg.startsWith('--manifest-dir=')) parsed.manifestDir = arg.slice('--manifest-dir='.length)
		else if (arg === '--platform') parsed.platform = argv[++i]
		else if (arg.startsWith('--platform=')) parsed.platform = arg.slice('--platform='.length)
	}
	return parsed
}

async function runCli(argv = process.argv.slice(2)) {
	const args = parseCliArgs(argv)
	if (!args.action) {
		console.error('Usage: node native-host/install.mjs <--install|--uninstall|--verify> [--manifest-dir <dir>] [--no-registry]')
		process.exitCode = 2
		return
	}
	if (args.action === 'install') {
		const res = await installNativeHost(args)
		console.log(JSON.stringify(res, null, 2))
		return
	}
	if (args.action === 'uninstall') {
		const res = await uninstallNativeHost(args)
		console.log(JSON.stringify(res, null, 2))
		return
	}
	if (args.action === 'verify') {
		const res = await verifyNativeHost(args)
		console.log(JSON.stringify(res, null, 2))
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	runCli().catch(err => {
		console.error(err && err.message ? err.message : err)
		process.exit(1)
	})
}
