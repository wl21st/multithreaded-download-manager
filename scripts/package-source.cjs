'use strict'

const { promises: fs } = require('fs')
const os = require('os')
const path = require('path')
const { runCommand, listZipEntries } = require('../build.js')
const {
	readManifestVersion,
	getSourceArchiveFilename,
} = require('./release-meta.cjs')

const ROOT = path.resolve(__dirname, '..')

const SOURCE_FILES = [
	'CHANGELOG.md',
	'LICENSE',
	'README.md',
	'REVIEWER_GUIDE.md',
	'build.js',
	'eslint.config.mjs',
	'eslint-suppressions.json',
	'package.json',
	'package-lock.json',
	'tsconfig.json',
]

const SOURCE_DIRS = [
	'src',
	'scripts',
	'native-host',
	'typings',
]

const EXCLUDED_REL_PREFIXES = [
	'typings/generated/',
]

function isExcludedRel(relPosix) {
	const base = path.posix.basename(relPosix)
	if (base === '.DS_Store') return true
	return EXCLUDED_REL_PREFIXES.some(prefix => relPosix === prefix.slice(0, -1) || relPosix.startsWith(prefix))
}

async function copyFilteredTree(srcRoot, relDir, destRoot) {
	const fullDir = path.join(srcRoot, relDir)
	const entries = await fs.readdir(fullDir, { withFileTypes: true })
	entries.sort((a, b) => a.name.localeCompare(b.name))
	for (const entry of entries) {
		const relPosix = path.posix.join(relDir, entry.name)
		if (isExcludedRel(relPosix)) continue
		const srcPath = path.join(srcRoot, relPosix)
		const destPath = path.join(destRoot, relPosix)
		if (entry.isDirectory()) {
			await fs.mkdir(destPath, { recursive: true })
			await copyFilteredTree(srcRoot, relPosix, destRoot)
		} else if (entry.isFile()) {
			await fs.mkdir(path.dirname(destPath), { recursive: true })
			await fs.copyFile(srcPath, destPath)
		}
	}
}

async function packageSourceArchive(options = {}) {
	const rootDir = path.resolve(options.rootDir || ROOT)
	const use7z = Boolean(options.use7z)
	const version = readManifestVersion(path.join(rootDir, 'src/manifest.cson'))
	const outPath = path.resolve(
		options.outPath || path.join(rootDir, getSourceArchiveFilename(version))
	)

	const stagingDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mdm-source-archive-'))
	try {
		for (const file of SOURCE_FILES) {
			const srcPath = path.join(rootDir, file)
			await fs.stat(srcPath)
			await fs.copyFile(srcPath, path.join(stagingDir, file))
		}
		for (const dir of SOURCE_DIRS) {
			await copyFilteredTree(rootDir, dir, stagingDir)
		}

		await fs.rm(outPath, { force: true })
		const topEntries = (await fs.readdir(stagingDir)).sort()
		if (use7z) {
			await runCommand('7z', ['a', '-tzip', outPath, ...topEntries], { cwd: stagingDir })
		} else {
			await runCommand('zip', ['-r', '-q', outPath, ...topEntries], { cwd: stagingDir })
		}

		const entries = await listZipEntries(outPath)
		for (const required of ['package.json', 'package-lock.json', 'build.js', 'src/manifest.cson', 'REVIEWER_GUIDE.md']) {
			if (!entries.includes(required)) {
				throw new Error(`Source archive verification failed: missing "${required}"`)
			}
		}
		for (const entry of entries) {
			if (
				entry.startsWith('node_modules/') ||
				entry.startsWith('.git/') ||
				entry.startsWith('.archify/') ||
				entry.startsWith('dist/') ||
				entry.startsWith('typings/generated/')
			) {
				throw new Error(`Source archive verification failed: unexpected entry "${entry}"`)
			}
		}
		return { version, outPath, entryCount: entries.length }
	} finally {
		await fs.rm(stagingDir, { recursive: true, force: true })
	}
}

if (require.main === module) {
	const use7z = process.argv.includes('--7z')
	packageSourceArchive({ use7z }).then(
		({ outPath, entryCount }) => {
			console.log(`Source archive ready: ${path.relative(ROOT, outPath)} (${entryCount} files)`)
		},
		err => {
			console.error(err && err.message ? err.message : String(err))
			process.exit(1)
		}
	)
}

module.exports = {
	packageSourceArchive,
}
