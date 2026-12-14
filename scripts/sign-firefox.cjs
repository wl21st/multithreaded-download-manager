'use strict'

const { promises: fs } = require('fs')
const os = require('os')
const path = require('path')
const { buildAll, runCommand, listZipEntries } = require('../build.js')
const { packageSourceArchive } = require('./package-source.cjs')
const {
	readManifestMetadata,
	getSignedXpiFilename,
	computeFileSha256,
} = require('./release-meta.cjs')

const ROOT = path.resolve(__dirname, '..')

async function signUnlisted(options = {}) {
	const rootDir = path.resolve(options.rootDir || ROOT)
	const apiKey = options.apiKey || process.env.AMO_JWT_ISSUER || process.env.WEB_EXT_API_KEY
	const apiSecret = options.apiSecret || process.env.AMO_JWT_SECRET || process.env.WEB_EXT_API_SECRET

	if (!apiKey || !apiSecret) {
		throw new Error(
			'Missing AMO API credentials. Set AMO_JWT_ISSUER and AMO_JWT_SECRET (or WEB_EXT_API_KEY and WEB_EXT_API_SECRET).'
		)
	}

	const meta = readManifestMetadata(path.join(rootDir, 'src/manifest.cson'))
	const { distDir } = await buildAll({ rootDir })

	await runCommand('web-ext', ['lint', '--source-dir', distDir, '--self-hosted', '--warnings-as-errors'], {
		cwd: rootDir,
	})

	const { outPath: sourceZipPath } = await packageSourceArchive({ rootDir })

	const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mdm-web-ext-sign-'))
	try {
		await runCommand(
			'web-ext',
			[
				'sign',
				'--channel=unlisted',
				'--source-dir',
				distDir,
				'--artifacts-dir',
				artifactsDir,
				'--upload-source-code',
				sourceZipPath,
			],
			{
				cwd: rootDir,
				env: {
					...process.env,
					WEB_EXT_API_KEY: apiKey,
					WEB_EXT_API_SECRET: apiSecret,
				},
			}
		)

		const produced = (await fs.readdir(artifactsDir)).filter(name => name.endsWith('.xpi')).sort()
		if (produced.length !== 1) {
			throw new Error(`Expected exactly 1 signed .xpi from web-ext sign, found ${produced.length}: ${produced.join(', ')}`)
		}

		const rawSignedPath = path.join(artifactsDir, produced[0])
		const entries = await listZipEntries(rawSignedPath)
		if (!entries.includes('META-INF/mozilla.rsa')) {
			throw new Error('Signed XPI verification failed: missing META-INF/mozilla.rsa signature.')
		}

		const finalSignedPath = path.resolve(
			options.outPath || path.join(rootDir, getSignedXpiFilename(meta.version))
		)
		await fs.copyFile(rawSignedPath, finalSignedPath)

		return {
			id: meta.id,
			version: meta.version,
			signedXpiPath: finalSignedPath,
			sourceZipPath,
			sha256: computeFileSha256(finalSignedPath),
		}
	} finally {
		await fs.rm(artifactsDir, { recursive: true, force: true })
	}
}

if (require.main === module) {
	signUnlisted().then(
		result => {
			console.log(`Signed XPI ready: ${path.relative(ROOT, result.signedXpiPath)}`)
			console.log(`Add-on ID: ${result.id}`)
			console.log(`Version: ${result.version}`)
			console.log(`Hash: ${result.sha256}`)
		},
		err => {
			console.error(err && err.message ? err.message : String(err))
			process.exit(1)
		}
	)
}

module.exports = {
	signUnlisted,
}
