'use strict'

const { promises: fs, watch } = require('fs')
const path = require('path')
const child_process = require('child_process')
const CSON = require('cson')
const pug = require('pug')
const stylus = require('stylus')
const {
	assertValidVersion,
	readManifestVersion,
	getXpiFilename,
	writeChangelogJson,
} = require('./scripts/release-meta.cjs')

const DEFAULT_SRC = 'src'
const DEFAULT_DIST = 'dist'
const DEFAULT_MESSAGES = '_locales/en/messages.cson'
const DEFAULT_CHANGELOG_MD = 'CHANGELOG.md'
const DEFAULT_DTS = 'typings/generated/messages.d.ts'

const SOURCE_ONLY_EXTENSIONS = new Set(['.ts', '.pug', '.styl', '.cson'])
const PUG_DEPENDENCY_RE = /^\s*(?:extends|include)\s+(.+?)\s*$/gm

function toPosix(p) {
	return p.split(path.sep).join('/')
}

function getLangArgs() {
	const lang = (process.env.LANG || '')
		.replace(/\..*/, '')
		.replace(/[^-0-9a-zA-Z_]/g, '')
	return lang ? ['--locale', lang] : []
}

function runCommand(command, args = [], options = {}) {
	return new Promise((resolve, reject) => {
		const child = child_process.spawn(command, args, {
			stdio: 'inherit',
			...options,
		})
		let settled = false
		child.on('error', err => {
			if (settled) return
			settled = true
			reject(err)
		})
		child.on('close', (code, signal) => {
			if (settled) return
			settled = true
			if (signal) {
				reject(new Error(`Command "${command}" terminated by signal ${signal}`))
			} else if (code !== 0) {
				reject(new Error(`Command "${command}" exited with code ${code}`))
			} else {
				resolve()
			}
		})
	})
}

async function mkdirs(filePath) {
	await fs.mkdir(path.dirname(filePath), { recursive: true })
}

async function listFiles(root) {
	const stat = await fs.stat(root)
	if (!stat.isDirectory()) return [root]
	const entries = await fs.readdir(root, { withFileTypes: true })
	entries.sort((a, b) => a.name.localeCompare(b.name))
	const nested = await Promise.all(
		entries.map(entry => listFiles(path.join(root, entry.name)))
	)
	return [].concat(...nested)
}

async function compileCson(srcPath, destPath) {
	const raw = await fs.readFile(srcPath, 'utf-8')
	const parsed = CSON.parseCSONString(raw, { filename: srcPath })
	if (parsed instanceof Error) {
		throw new Error(`Failed to parse CSON "${srcPath}": ${parsed.message}`)
	}
	if (parsed === undefined || parsed === null || typeof parsed !== 'object') {
		throw new Error(`Failed to parse CSON "${srcPath}": expected object/array result`)
	}
	await mkdirs(destPath)
	await fs.writeFile(destPath, JSON.stringify(parsed, null, 2) + '\n', 'utf-8')
}

async function compileStylus(srcPath, destPath) {
	const raw = await fs.readFile(srcPath, 'utf-8')
	const css = await new Promise((resolve, reject) => {
		stylus.render(raw, { filename: srcPath }, (err, out) => {
			if (err) reject(err)
			else resolve(out)
		})
	})
	await mkdirs(destPath)
	await fs.writeFile(destPath, css, 'utf-8')
}

async function compilePug(srcPath, destPath) {
	const html = pug.renderFile(srcPath, { pretty: true })
	await mkdirs(destPath)
	await fs.writeFile(destPath, html, 'utf-8')
}

async function findPugPartials(srcDir, files) {
	const pugFiles = new Set()
	for (const file of files) {
		if (file.endsWith('.pug')) {
			pugFiles.add(toPosix(path.relative(srcDir, file)))
		}
	}

	const partials = new Set()
	for (const rel of pugFiles) {
		if (rel.endsWith('.i.pug')) {
			partials.add(rel)
		}
		const fullPath = path.join(srcDir, rel)
		const content = await fs.readFile(fullPath, 'utf-8')
		PUG_DEPENDENCY_RE.lastIndex = 0
		let match
		while ((match = PUG_DEPENDENCY_RE.exec(content)) !== null) {
			const target = match[1].trim()
			if (!target) continue
			const dir = path.posix.dirname(rel)
			let resolved = path.posix.normalize(
				dir === '.' ? target : path.posix.join(dir, target)
			)
			if (!resolved.endsWith('.pug') && pugFiles.has(`${resolved}.pug`)) {
				resolved = `${resolved}.pug`
			}
			if (pugFiles.has(resolved)) {
				partials.add(resolved)
			}
		}
	}
	return partials
}

async function buildMessages(
	srcDir = path.resolve(__dirname, DEFAULT_SRC),
	dtsPath = path.resolve(__dirname, DEFAULT_DTS)
) {
	await mkdirs(dtsPath)
	const messagesPath = path.join(srcDir, DEFAULT_MESSAGES)
	const raw = await fs.readFile(messagesPath, 'utf-8')
	let content = 'interface I18nMessages {\n'
	for (const line of raw.split(/\r|\n/)) {
		const [matched, key] = line.match(/^(\w+):\s*(?:#|$)/) || []
		if (matched) content += `\t${key}: string\n`
	}
	content += '}\n'
	const prev = await fs.readFile(dtsPath, 'utf-8').catch(() => null)
	if (prev !== content) {
		await fs.writeFile(dtsPath, content, 'utf-8')
	}
	return dtsPath
}

function buildChangelog(
	changelogPath = path.resolve(__dirname, DEFAULT_CHANGELOG_MD),
	outPath = path.resolve(__dirname, DEFAULT_DIST, 'changelog.json')
) {
	return writeChangelogJson(changelogPath, outPath)
}

function getDestPath(srcDir, distDir, srcPath, partials) {
	const rel = toPosix(path.relative(srcDir, srcPath))
	const ext = path.posix.extname(rel)
	if (ext === '.ts') return null
	if (ext === '.pug') {
		if (partials && partials.has(rel)) return null
		return path.join(distDir, rel.slice(0, -4) + '.html')
	}
	if (ext === '.cson') {
		return path.join(distDir, rel.slice(0, -5) + '.json')
	}
	if (ext === '.styl') {
		return path.join(distDir, rel.slice(0, -5) + '.css')
	}
	return path.join(distDir, rel)
}

async function buildAsset(srcDir, distDir, srcPath, partials) {
	const destPath = getDestPath(srcDir, distDir, srcPath, partials)
	if (!destPath) return null
	const ext = path.extname(srcPath)
	if (ext === '.cson') {
		await compileCson(srcPath, destPath)
	} else if (ext === '.styl') {
		await compileStylus(srcPath, destPath)
	} else if (ext === '.pug') {
		await compilePug(srcPath, destPath)
	} else {
		await mkdirs(destPath)
		await fs.copyFile(srcPath, destPath)
	}
	return destPath
}

function collectManifestAssetPaths(manifest) {
	const refs = []
	const pushRef = value => {
		if (typeof value === 'string' && value.trim()) {
			refs.push(value.trim())
		}
	}

	if (manifest.icons && typeof manifest.icons === 'object') {
		for (const iconPath of Object.values(manifest.icons)) pushRef(iconPath)
	}
	if (manifest.browser_action) {
		pushRef(manifest.browser_action.default_icon)
		pushRef(manifest.browser_action.default_popup)
		if (Array.isArray(manifest.browser_action.theme_icons)) {
			for (const entry of manifest.browser_action.theme_icons) {
				if (entry) {
					pushRef(entry.light)
					pushRef(entry.dark)
				}
			}
		}
	}
	if (manifest.sidebar_action) {
		pushRef(manifest.sidebar_action.default_icon)
		pushRef(manifest.sidebar_action.default_panel)
	}
	if (manifest.background) {
		pushRef(manifest.background.page)
		if (Array.isArray(manifest.background.scripts)) {
			for (const script of manifest.background.scripts) pushRef(script)
		}
	}
	if (manifest.options_ui) {
		pushRef(manifest.options_ui.page)
	}
	if (manifest.default_locale) {
		pushRef(`_locales/${manifest.default_locale}/messages.json`)
	}
	return refs
}

async function verifyDist(distDir, options = {}) {
	const { expectedVersion, allowSourceMaps = false } = options
	const manifestPath = path.join(distDir, 'manifest.json')
	let manifestRaw
	try {
		manifestRaw = await fs.readFile(manifestPath, 'utf-8')
	} catch (err) {
		throw new Error(`dist verification failed: missing manifest.json (${err.message})`)
	}
	let manifest
	try {
		manifest = JSON.parse(manifestRaw)
	} catch (err) {
		throw new Error(`dist verification failed: invalid manifest.json (${err.message})`)
	}
	if (!manifest || typeof manifest !== 'object') {
		throw new Error('dist verification failed: manifest.json must be a JSON object')
	}
	assertValidVersion(manifest.version)
	if (expectedVersion && manifest.version !== expectedVersion) {
		throw new Error(
			`dist verification failed: manifest.json version "${manifest.version}" does not match expected "${expectedVersion}"`
		)
	}

	const resolvedDist = path.resolve(distDir)
	for (const ref of collectManifestAssetPaths(manifest)) {
		const cleanRel = ref.split('#')[0].split('?')[0].replace(/^\/+/, '')
		if (!cleanRel) continue
		const targetPath = path.resolve(resolvedDist, cleanRel)
		if (targetPath !== resolvedDist && !targetPath.startsWith(resolvedDist + path.sep)) {
			throw new Error(`dist verification failed: manifest asset "${ref}" escapes dist/`)
		}
		try {
			const stat = await fs.stat(targetPath)
			if (!stat.isFile()) {
				throw new Error(`not a file`)
			}
		} catch {
			throw new Error(`dist verification failed: manifest asset "${cleanRel}" is missing`)
		}
	}

	const changelogPath = path.join(distDir, 'changelog.json')
	let changelogRaw
	try {
		changelogRaw = await fs.readFile(changelogPath, 'utf-8')
	} catch (err) {
		throw new Error(`dist verification failed: missing changelog.json (${err.message})`)
	}
	let changelog
	try {
		changelog = JSON.parse(changelogRaw)
	} catch (err) {
		throw new Error(`dist verification failed: invalid changelog.json (${err.message})`)
	}
	if (!changelog || !Array.isArray(changelog.releases)) {
		throw new Error('dist verification failed: changelog.json must contain a "releases" array')
	}

	const files = await listFiles(distDir)
	for (const file of files) {
		const rel = toPosix(path.relative(distDir, file))
		const ext = path.posix.extname(rel)
		if (SOURCE_ONLY_EXTENSIONS.has(ext)) {
			throw new Error(`dist verification failed: source-only file leaked into dist/: "${rel}"`)
		}
		if (!allowSourceMaps && ext === '.map') {
			throw new Error(`dist verification failed: source map leaked into non-watch dist/: "${rel}"`)
		}
		if (rel.startsWith('_locales/') && rel.endsWith('/messages.json')) {
			let localeObj
			try {
				localeObj = JSON.parse(await fs.readFile(file, 'utf-8'))
			} catch (err) {
				throw new Error(`dist verification failed: invalid locale JSON "${rel}" (${err.message})`)
			}
			if (!localeObj || typeof localeObj !== 'object' || Array.isArray(localeObj)) {
				throw new Error(`dist verification failed: locale "${rel}" must be a JSON object`)
			}
		}
	}
}

async function listZipEntries(xpiPath) {
	const buf = await fs.readFile(xpiPath)
	const minEocd = Math.max(0, buf.length - 22 - 65535)
	let eocdOffset = -1
	for (let i = buf.length - 22; i >= minEocd; i--) {
		if (buf.readUInt32LE(i) === 0x06054b50) {
			const commentLen = buf.readUInt16LE(i + 20)
			if (i + 22 + commentLen === buf.length) {
				eocdOffset = i
				break
			}
		}
	}
	if (eocdOffset === -1) {
		throw new Error(`Invalid ZIP/XPI archive "${xpiPath}": End of Central Directory not found`)
	}

	const totalEntries = buf.readUInt16LE(eocdOffset + 10)
	const cdSize = buf.readUInt32LE(eocdOffset + 12)
	const cdOffset = buf.readUInt32LE(eocdOffset + 16)
	if (cdOffset + cdSize > eocdOffset) {
		throw new Error(`Invalid ZIP/XPI archive "${xpiPath}": Central Directory out of bounds`)
	}

	const entries = []
	let offset = cdOffset
	for (let idx = 0; idx < totalEntries; idx++) {
		if (offset + 46 > cdOffset + cdSize || buf.readUInt32LE(offset) !== 0x02014b50) {
			throw new Error(`Invalid ZIP/XPI archive "${xpiPath}": corrupt Central Directory entry at ${offset}`)
		}
		const flags = buf.readUInt16LE(offset + 8)
		const nameLen = buf.readUInt16LE(offset + 28)
		const extraLen = buf.readUInt16LE(offset + 30)
		const commentLen = buf.readUInt16LE(offset + 32)
		const rawName = buf.subarray(offset + 46, offset + 46 + nameLen)
		const name = rawName.toString((flags & 0x800) ? 'utf8' : 'latin1').replace(/\\/g, '/')
		if (!name.endsWith('/')) {
			entries.push(name)
		}
		offset += 46 + nameLen + extraLen + commentLen
	}
	entries.sort()
	return entries
}

async function verifyXpi(xpiPath, distDir) {
	const stat = await fs.stat(xpiPath).catch(() => null)
	if (!stat || !stat.isFile() || stat.size === 0) {
		throw new Error(`XPI verification failed: "${xpiPath}" is missing or empty`)
	}
	const zipEntries = await listZipEntries(xpiPath)
	const distEntries = (await listFiles(distDir))
		.map(f => toPosix(path.relative(distDir, f)))
		.sort()

	const zipSet = new Set(zipEntries)
	const distSet = new Set(distEntries)
	const missingFromXpi = distEntries.filter(entry => !zipSet.has(entry))
	const extraInXpi = zipEntries.filter(entry => !distSet.has(entry))
	if (missingFromXpi.length || extraInXpi.length) {
		const details = []
		if (missingFromXpi.length) details.push(`missing in XPI: ${missingFromXpi.slice(0, 5).join(', ')}`)
		if (extraInXpi.length) details.push(`extra in XPI: ${extraInXpi.slice(0, 5).join(', ')}`)
		throw new Error(`XPI verification failed (${details.join('; ')})`)
	}
}

async function packageXpi(options = {}) {
	const distDir = path.resolve(options.distDir || path.join(__dirname, DEFAULT_DIST))
	const xpiPath = path.resolve(options.xpiPath)
	const use7z = Boolean(options.use7z)

	await fs.rm(xpiPath, { force: true })
	const topEntries = (await fs.readdir(distDir)).sort()
	if (topEntries.length === 0) {
		throw new Error(`Cannot package empty directory "${distDir}"`)
	}

	if (use7z) {
		await runCommand('7z', ['a', '-tzip', xpiPath, ...topEntries], { cwd: distDir })
	} else {
		await runCommand('zip', ['-r', '-q', xpiPath, ...topEntries], { cwd: distDir })
	}
	await verifyXpi(xpiPath, distDir)
	return xpiPath
}

async function buildAll(options = {}) {
	const rootDir = path.resolve(options.rootDir || __dirname)
	const srcDir = path.resolve(rootDir, options.srcDir || DEFAULT_SRC)
	const distDir = path.resolve(rootDir, options.distDir || DEFAULT_DIST)
	const changelogPath = path.resolve(rootDir, options.changelogPath || DEFAULT_CHANGELOG_MD)
	const dtsPath = path.resolve(rootDir, options.dtsPath || DEFAULT_DTS)
	const skipTsc = Boolean(options.skipTsc)

	const version = readManifestVersion(path.join(srcDir, 'manifest.cson'))
	await fs.rm(distDir, { recursive: true, force: true })
	await fs.mkdir(distDir, { recursive: true })

	await buildMessages(srcDir, dtsPath)
	buildChangelog(changelogPath, path.join(distDir, 'changelog.json'))

	const files = await listFiles(srcDir)
	const partials = await findPugPartials(srcDir, files)

	const tscArgs = [require.resolve('typescript/bin/tsc'), ...getLangArgs()]
	if (path.resolve(distDir) !== path.resolve(rootDir, DEFAULT_DIST)) {
		tscArgs.push('-p', path.join(rootDir, 'tsconfig.json'), '--outDir', distDir)
	}

	const tasks = files.map(file => buildAsset(srcDir, distDir, file, partials))
	if (!skipTsc) {
		tasks.push(runCommand(process.execPath, tscArgs, { cwd: rootDir }))
	}
	await Promise.all(tasks)

	await verifyDist(distDir, { expectedVersion: version, allowSourceMaps: false })
	return { version, distDir }
}

function getPossibleWatchDestPaths(srcDir, distDir, srcPath) {
	const rel = toPosix(path.relative(srcDir, srcPath))
	const ext = path.posix.extname(rel)
	if (rel.endsWith('.d.ts')) return []
	if (ext === '.ts') {
		const base = rel.slice(0, -3)
		return [
			path.join(distDir, `${base}.js`),
			path.join(distDir, `${base}.js.map`),
		]
	}
	if (ext === '.pug') return [path.join(distDir, rel.slice(0, -4) + '.html')]
	if (ext === '.cson') return [path.join(distDir, rel.slice(0, -5) + '.json')]
	if (ext === '.styl') return [path.join(distDir, rel.slice(0, -5) + '.css')]
	return [path.join(distDir, rel)]
}

async function startWatch(options = {}) {
	const rootDir = path.resolve(options.rootDir || __dirname)
	const srcDir = path.resolve(rootDir, options.srcDir || DEFAULT_SRC)
	const distDir = path.resolve(rootDir, options.distDir || DEFAULT_DIST)
	const changelogPath = path.resolve(rootDir, options.changelogPath || DEFAULT_CHANGELOG_MD)
	const dtsPath = path.resolve(rootDir, options.dtsPath || DEFAULT_DTS)
	const skipTsc = Boolean(options.skipTsc)
	const debounceMs = typeof options.debounceMs === 'number' ? options.debounceMs : 30
	const onError = options.onError || (err => console.error(err && err.message ? err.message : err))

	readManifestVersion(path.join(srcDir, 'manifest.cson'))
	await fs.mkdir(distDir, { recursive: true })
	await buildMessages(srcDir, dtsPath)
	buildChangelog(changelogPath, path.join(distDir, 'changelog.json'))

	const initialFiles = await listFiles(srcDir)
	let partials = await findPugPartials(srcDir, initialFiles)
	await Promise.all(initialFiles.map(file => buildAsset(srcDir, distDir, file, partials)))

	let closed = false
	const dirWatchers = new Map()
	const timers = new Map()
	const pendingOps = new Set()
	let queue = Promise.resolve()

	function enqueue(fn) {
		if (closed) return Promise.resolve()
		const task = queue.then(async () => {
			if (!closed) await fn()
		}).catch(err => {
			onError(err)
		})
		queue = task
		pendingOps.add(task)
		task.finally(() => pendingOps.delete(task))
		return task
	}

	async function rebuildAllPug() {
		const files = await listFiles(srcDir)
		partials = await findPugPartials(srcDir, files)
		for (const file of files) {
			if (file.endsWith('.pug')) {
				const rel = toPosix(path.relative(srcDir, file))
				if (partials.has(rel)) {
					await fs.rm(path.join(distDir, rel.slice(0, -4) + '.html'), { force: true })
				} else {
					await buildAsset(srcDir, distDir, file, partials)
				}
			}
		}
	}

	async function handleDelete(targetPath) {
		for (const [watchedDir, watcher] of Array.from(dirWatchers.entries())) {
			if (watchedDir === targetPath || watchedDir.startsWith(targetPath + path.sep)) {
				watcher.close()
				dirWatchers.delete(watchedDir)
			}
		}
		if (targetPath === srcDir) return
		const destPaths = getPossibleWatchDestPaths(srcDir, distDir, targetPath)
		for (const destPath of destPaths) {
			await fs.rm(destPath, { recursive: true, force: true })
		}
		if (targetPath.endsWith('.pug')) {
			await rebuildAllPug()
		}
	}

	async function syncPath(targetPath) {
		let stat
		try {
			stat = await fs.stat(targetPath)
		} catch (err) {
			if (err && err.code === 'ENOENT') {
				await handleDelete(targetPath)
				return
			}
			throw err
		}

		if (stat.isDirectory()) {
			await watchTree(targetPath)
			const files = await listFiles(targetPath)
			if (files.some(f => f.endsWith('.pug'))) {
				await rebuildAllPug()
			}
			for (const file of files) {
				if (!file.endsWith('.pug')) {
					await buildAsset(srcDir, distDir, file, partials)
				}
			}
			return
		}

		if (!stat.isFile()) return

		const rel = toPosix(path.relative(srcDir, targetPath))
		if (rel === DEFAULT_MESSAGES) {
			await buildMessages(srcDir, dtsPath)
			await buildAsset(srcDir, distDir, targetPath, partials)
			return
		}
		if (rel === 'manifest.cson') {
			readManifestVersion(targetPath)
			await buildAsset(srcDir, distDir, targetPath, partials)
			return
		}
		if (rel.endsWith('.pug')) {
			const files = await listFiles(srcDir)
			const nextPartials = await findPugPartials(srcDir, files)
			const wasOrIsPartial = partials.has(rel) || nextPartials.has(rel)
			partials = nextPartials
			if (wasOrIsPartial) {
				await rebuildAllPug()
			} else {
				await buildAsset(srcDir, distDir, targetPath, partials)
			}
			return
		}
		if (rel.endsWith('.ts')) {
			return
		}
		await buildAsset(srcDir, distDir, targetPath, partials)
	}

	function scheduleSync(targetPath) {
		if (closed) return
		const prevTimer = timers.get(targetPath)
		if (prevTimer) clearTimeout(prevTimer)
		const timer = setTimeout(() => {
			timers.delete(targetPath)
			enqueue(() => syncPath(targetPath))
		}, debounceMs)
		timers.set(targetPath, timer)
	}

	function watchDirectory(dirPath) {
		if (closed || dirWatchers.has(dirPath)) return
		const watcher = watch(dirPath, (_eventType, filename) => {
			if (closed) return
			if (filename) {
				scheduleSync(path.join(dirPath, filename.toString()))
			} else {
				scheduleSync(dirPath)
			}
		})
		watcher.on('error', err => onError(err))
		dirWatchers.set(dirPath, watcher)
	}

	async function watchTree(root) {
		if (closed) return
		watchDirectory(root)
		const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => [])
		for (const entry of entries) {
			if (entry.isDirectory()) {
				await watchTree(path.join(root, entry.name))
			}
		}
	}

	await watchTree(srcDir)

	const changelogDir = path.dirname(changelogPath)
	const changelogBase = path.basename(changelogPath)
	const changelogWatcher = watch(changelogDir, (_eventType, filename) => {
		if (closed) return
		if (!filename || filename.toString() === changelogBase) {
			const key = `changelog:${changelogPath}`
			const prevTimer = timers.get(key)
			if (prevTimer) clearTimeout(prevTimer)
			const timer = setTimeout(() => {
				timers.delete(key)
				enqueue(async () => {
					const exists = await fs.stat(changelogPath).then(() => true).catch(() => false)
					if (exists) {
						buildChangelog(changelogPath, path.join(distDir, 'changelog.json'))
					}
				})
			}, debounceMs)
			timers.set(key, timer)
		}
	})
	changelogWatcher.on('error', err => onError(err))

	let tscChild = null
	if (!skipTsc) {
		const tscArgs = [require.resolve('typescript/bin/tsc'), '-w', '--sourceMap', ...getLangArgs()]
		if (path.resolve(distDir) !== path.resolve(rootDir, DEFAULT_DIST)) {
			tscArgs.push('-p', path.join(rootDir, 'tsconfig.json'), '--outDir', distDir)
		}
		tscChild = child_process.spawn(process.execPath, tscArgs, {
			cwd: rootDir,
			stdio: 'inherit',
		})
		tscChild.on('error', err => onError(err))
	}

	async function flush() {
		while (timers.size > 0 || pendingOps.size > 0) {
			if (timers.size > 0) {
				await new Promise(resolve => setTimeout(resolve, debounceMs + 10))
			}
			await queue
		}
	}

	async function close() {
		closed = true
		for (const timer of timers.values()) clearTimeout(timer)
		timers.clear()
		for (const watcher of dirWatchers.values()) watcher.close()
		dirWatchers.clear()
		changelogWatcher.close()
		if (tscChild && tscChild.exitCode === null && tscChild.signalCode === null) {
			await new Promise(resolve => {
				const done = () => resolve()
				tscChild.once('close', done)
				tscChild.kill('SIGTERM')
				setTimeout(done, 2000)
			})
		}
		await queue.catch(() => { })
	}

	return { close, flush }
}

async function main(argv = process.argv.slice(2)) {
	if (argv.includes('--watch')) {
		const controller = await startWatch()
		const shutdown = () => {
			controller.close().then(() => process.exit(0), () => process.exit(1))
		}
		process.once('SIGINT', shutdown)
		process.once('SIGTERM', shutdown)
		return
	}

	const { version, distDir } = await buildAll()
	if (argv.includes('--xpi')) {
		const xpiPath = path.resolve(__dirname, getXpiFilename(version))
		await packageXpi({
			distDir,
			xpiPath,
			use7z: argv.includes('--7z'),
		})
	}
}

if (require.main === module) {
	main().catch(error => {
		console.error(error && error.message ? error.message : error)
		process.exit(1)
	})
}

module.exports = {
	runCommand,
	compileCson,
	compileStylus,
	compilePug,
	findPugPartials,
	buildMessages,
	buildChangelog,
	buildAll,
	packageXpi,
	verifyDist,
	listZipEntries,
	verifyXpi,
	startWatch,
	main,
}
