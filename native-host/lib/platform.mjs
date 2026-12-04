import { execFile as cbExecFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { ERROR_CODES, HostError, assertValidString } from './protocol.mjs'

const defaultExecFile = promisify(cbExecFile)

function utf8Env(env) {
	return {
		...env,
		LC_ALL: env.LC_ALL && env.LC_ALL.toLowerCase().includes('utf') ? env.LC_ALL : 'en_US.UTF-8',
		LANG: env.LANG && env.LANG.toLowerCase().includes('utf') ? env.LANG : 'en_US.UTF-8',
	}
}

export function encodePowerShellCommand(script) {
	return Buffer.from(script, 'utf16le').toString('base64')
}

function isExistingDir(dirPath, statSync) {
	try {
		return statSync(dirPath).isDirectory()
	} catch {
		return false
	}
}

function expandWindowsEnvVars(value, env) {
	return value.replace(/%([^%]+)%/g, (full, key) => {
		const exact = env[key]
		if (exact !== undefined) return exact
		const lower = key.toLowerCase()
		for (const [k, v] of Object.entries(env)) {
			if (k.toLowerCase() === lower && v !== undefined) return v
		}
		return full
	})
}

export function parseXdgUserDirsDownload(content, homedir) {
	for (const rawLine of content.split(/\r?\n/)) {
		const line = rawLine.trim()
		if (!line || line.startsWith('#')) continue
		const match = /^XDG_DOWNLOAD_DIR\s*=\s*(.+)$/.exec(line)
		if (!match) continue
		let val = match[1].trim()
		if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
			val = val.slice(1, -1)
		}
		val = val.replace(/\\(["\\$`])/g, '$1')
		val = val.replace(/^\$\{HOME\}(?=\/|$)/, homedir).replace(/^\$HOME(?=\/|$)/, homedir)
		if (val && val.startsWith('/')) {
			return path.posix.normalize(val)
		}
	}
	return undefined
}

export async function resolveSystemDownloads(deps = {}) {
	const platform = deps.platform ?? process.platform
	const env = deps.env ?? process.env
	const homedir = deps.homedir ?? os.homedir()
	const statSync = deps.statSync ?? fs.statSync
	const readFileSync = deps.readFileSync ?? fs.readFileSync
	const execFile = deps.execFile ?? defaultExecFile

	if (platform === 'darwin') {
		const candidate = path.posix.join(homedir, 'Downloads')
		if (isExistingDir(candidate, statSync)) {
			return { path: candidate, source: 'macos-home-downloads' }
		}
		throw new HostError(
			ERROR_CODES.VOLUME_UNAVAILABLE,
			`System Downloads folder does not exist at "${candidate}"; please configure an explicit folder.`
		)
	}

	if (platform === 'linux') {
		const configHome = env.XDG_CONFIG_HOME || path.posix.join(homedir, '.config')
		const userDirsFile = path.posix.join(configHome, 'user-dirs.dirs')
		try {
			const content = readFileSync(userDirsFile, 'utf8')
			const xdgPath = parseXdgUserDirsDownload(content, homedir)
			if (xdgPath && isExistingDir(xdgPath, statSync)) {
				return { path: xdgPath, source: 'xdg-user-dirs' }
			}
		} catch {
			// Fall through to ~/Downloads check
		}
		const fallback = path.posix.join(homedir, 'Downloads')
		if (isExistingDir(fallback, statSync)) {
			return { path: fallback, source: 'linux-home-downloads' }
		}
		throw new HostError(
			ERROR_CODES.VOLUME_UNAVAILABLE,
			'System Downloads folder could not be resolved (XDG_DOWNLOAD_DIR and ~/Downloads unavailable); please configure an explicit folder.'
		)
	}

	if (platform === 'win32') {
		const psScript = [
			'[Console]::OutputEncoding = [Text.Encoding]::UTF8',
			"$p = (Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders' -Name '{374DE290-123F-4565-9164-39C4925E467B}' -ErrorAction Stop).'{374DE290-123F-4565-9164-39C4925E467B}'",
			'Write-Output $p',
		].join('; ')
		try {
			const { stdout } = await execFile(
				'powershell.exe',
				['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(psScript)],
				{ env }
			)
			const raw = String(stdout || '').trim()
			if (raw) {
				const expanded = path.win32.normalize(expandWindowsEnvVars(raw, env))
				if (isExistingDir(expanded, statSync)) {
					return { path: expanded, source: 'windows-shell-folders' }
				}
			}
		} catch {
			// Fall through to %USERPROFILE%\Downloads check
		}
		const baseProfile = env.USERPROFILE || homedir
		const fallback = path.win32.join(baseProfile, 'Downloads')
		if (isExistingDir(fallback, statSync)) {
			return { path: fallback, source: 'windows-home-downloads' }
		}
		throw new HostError(
			ERROR_CODES.VOLUME_UNAVAILABLE,
			'System Downloads folder could not be resolved; please configure an explicit folder.'
		)
	}

	throw new HostError(
		ERROR_CODES.VOLUME_UNAVAILABLE,
		`Unsupported platform "${platform}" for system Downloads resolution; please configure an explicit folder.`
	)
}

export async function pickFolder({ initialPath = '' } = {}, deps = {}) {
	const platform = deps.platform ?? process.platform
	const env = deps.env ?? process.env
	const execFile = deps.execFile ?? defaultExecFile
	const trimmedInitial = initialPath ? assertValidString(initialPath, 'initialPath', { allowEmpty: true, code: ERROR_CODES.FILENAME_INVALID }).trim() : ''

	if (platform === 'darwin') {
		const appleScript = [
			'on run argv',
			'  if (count of argv) > 0 then',
			'    try',
			'      set defaultLoc to POSIX file (item 1 of argv)',
			'      set chosen to choose folder with prompt "Select download destination folder" default location defaultLoc',
			'    on error errMsg number errNum',
			'      if errNum is -128 then return ""',
			'      set chosen to choose folder with prompt "Select download destination folder"',
			'    end try',
			'  else',
			'    set chosen to choose folder with prompt "Select download destination folder"',
			'  end if',
			'  return POSIX path of chosen',
			'end run',
		].join('\n')
		const args = ['-e', appleScript, ...(trimmedInitial ? [trimmedInitial] : [])]
		try {
			const { stdout } = await execFile('osascript', args, { env: utf8Env(env) })
			let selected = String(stdout || '').replace(/\r?\n$/, '')
			if (!selected) return { cancelled: true }
			if (selected.length > 1 && selected.endsWith('/')) selected = selected.slice(0, -1)
			return { cancelled: false, path: selected }
		} catch (err) {
			const stderr = String(err?.stderr || err?.message || '')
			if (err?.code === 1 || stderr.includes('-128') || /cancel/i.test(stderr)) {
				return { cancelled: true }
			}
			if (err?.code === 'ENOENT') {
				throw new HostError(ERROR_CODES.PICKER_UNAVAILABLE, 'osascript is unavailable on this system')
			}
			throw new HostError(ERROR_CODES.IO_ERROR, `Folder picker failed: ${err.message}`)
		}
	}

	if (platform === 'win32') {
		const psScript = [
			'[Console]::OutputEncoding = [Text.Encoding]::UTF8',
			'Add-Type -AssemblyName System.Windows.Forms',
			'$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
			'$dlg.Description = "Select download destination folder"',
			'$dlg.ShowNewFolderButton = $true',
			'if ($env:MDM_INITIAL_PATH -and (Test-Path -LiteralPath $env:MDM_INITIAL_PATH)) { $dlg.SelectedPath = $env:MDM_INITIAL_PATH }',
			'$res = $dlg.ShowDialog()',
			'if ($res -eq [System.Windows.Forms.DialogResult]::OK -and $dlg.SelectedPath) { Write-Output ("PATH:" + $dlg.SelectedPath) } else { Write-Output "CANCEL" }',
		].join('; ')
		try {
			const { stdout } = await execFile(
				'powershell.exe',
				['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encodePowerShellCommand(psScript)],
				{ env: { ...env, MDM_INITIAL_PATH: trimmedInitial } }
			)
			const out = String(stdout || '').trim()
			if (!out || out === 'CANCEL') return { cancelled: true }
			if (out.startsWith('PATH:')) {
				return { cancelled: false, path: out.slice('PATH:'.length) }
			}
			return { cancelled: true }
		} catch (err) {
			if (err?.code === 'ENOENT') {
				throw new HostError(ERROR_CODES.PICKER_UNAVAILABLE, 'PowerShell is unavailable for folder selection')
			}
			throw new HostError(ERROR_CODES.IO_ERROR, `Folder picker failed: ${err.message}`)
		}
	}

	if (platform === 'linux') {
		const zenityArgs = ['--file-selection', '--directory', '--title=Select download destination folder']
		if (trimmedInitial) {
			zenityArgs.push(`--filename=${trimmedInitial.endsWith('/') ? trimmedInitial : trimmedInitial + '/'}`)
		}
		try {
			const { stdout } = await execFile('zenity', zenityArgs, { env: utf8Env(env) })
			const selected = String(stdout || '').replace(/\r?\n$/, '')
			return selected ? { cancelled: false, path: selected } : { cancelled: true }
		} catch (zenityErr) {
			if (zenityErr?.code !== 'ENOENT') {
				if (zenityErr?.code === 1 || zenityErr?.code === 5) return { cancelled: true }
				throw new HostError(ERROR_CODES.IO_ERROR, `zenity folder picker failed: ${zenityErr.message}`)
			}
		}

		const kdialogArgs = ['--getexistingdirectory', ...(trimmedInitial ? [trimmedInitial] : [])]
		try {
			const { stdout } = await execFile('kdialog', kdialogArgs, { env: utf8Env(env) })
			const selected = String(stdout || '').replace(/\r?\n$/, '')
			return selected ? { cancelled: false, path: selected } : { cancelled: true }
		} catch (kErr) {
			if (kErr?.code === 'ENOENT') {
				throw new HostError(
					ERROR_CODES.PICKER_UNAVAILABLE,
					'No desktop folder picker (zenity or kdialog) is installed; enter the folder path manually.'
				)
			}
			if (kErr?.code === 1) return { cancelled: true }
			throw new HostError(ERROR_CODES.IO_ERROR, `kdialog folder picker failed: ${kErr.message}`)
		}
	}

	throw new HostError(ERROR_CODES.PICKER_UNAVAILABLE, `Folder picker unsupported on platform "${platform}"`)
}

export async function openNativeFile(filePath, deps = {}) {
	const platform = deps.platform ?? process.platform
	const env = deps.env ?? process.env
	const execFile = deps.execFile ?? defaultExecFile

	if (platform === 'darwin') {
		await execFile('open', [filePath], { env: utf8Env(env) })
		return
	}
	if (platform === 'linux') {
		await execFile('xdg-open', [filePath], { env: utf8Env(env) })
		return
	}
	if (platform === 'win32') {
		const script = 'Start-Process -LiteralPath $env:MDM_TARGET_PATH'
		await execFile(
			'powershell.exe',
			['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(script)],
			{ env: { ...env, MDM_TARGET_PATH: filePath } }
		)
		return
	}
	throw new HostError(ERROR_CODES.IO_ERROR, `Unsupported platform "${platform}" for openFile`)
}

export async function revealNativeFile(filePath, deps = {}) {
	const platform = deps.platform ?? process.platform
	const env = deps.env ?? process.env
	const execFile = deps.execFile ?? defaultExecFile

	if (platform === 'darwin') {
		await execFile('open', ['-R', filePath], { env: utf8Env(env) })
		return
	}
	if (platform === 'win32') {
		const normalized = path.win32.normalize(filePath)
		await execFile('explorer.exe', [`/select,${normalized}`], { env })
		return
	}
	if (platform === 'linux') {
		const fileUri = pathToFileURL(filePath).href
		try {
			await execFile(
				'dbus-send',
				[
					'--session',
					'--dest=org.freedesktop.FileManager1',
					'--type=method_call',
					'/org/freedesktop/FileManager1',
					'org.freedesktop.FileManager1.ShowItems',
					`array:string:${fileUri}`,
					'string:',
				],
				{ env: utf8Env(env) }
			)
			return
		} catch {
			await execFile('xdg-open', [path.posix.dirname(filePath)], { env: utf8Env(env) })
			return
		}
	}
	throw new HostError(ERROR_CODES.IO_ERROR, `Unsupported platform "${platform}" for revealFile`)
}
