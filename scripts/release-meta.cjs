'use strict'

const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const CSON = require('cson')

const ROOT = path.resolve(__dirname, '..')
const DEFAULT_MANIFEST_PATH = path.join(ROOT, 'src/manifest.cson')
const DEFAULT_CHANGELOG_PATH = path.join(ROOT, 'CHANGELOG.md')
const DEFAULT_CHANGELOG_JSON_PATH = path.join(ROOT, 'dist/changelog.json')

const VERSION_RE = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/
const MANIFEST_VERSION_LINE_RE = /^(\s*version\s*:\s*)(['"])([^'"]*)\2(.*)$/m
const RELEASE_HEADING_RE = /^##\s+\[([^\]]+)\](?:\s*-\s*(\S+))?\s*$/
const SECTION_HEADING_RE = /^###\s+(.+?)\s*$/
const BULLET_RE = /^[-*]\s+(.+?)\s*$/
const CONTINUATION_RE = /^\s{2,}(\S.*)$/

const ARTIFACT_PREFIX = 'multithreaded-download-manager-'
const ARTIFACT_SUFFIX = '.unsigned.xpi'
const SIGNED_ARTIFACT_SUFFIX = '-signed.xpi'
const SOURCE_ARCHIVE_SUFFIX = '-source.zip'

function isValidVersion(version) {
	return typeof version === 'string' && VERSION_RE.test(version)
}

function assertValidVersion(version) {
	if (!isValidVersion(version)) {
		throw new Error(
			`Invalid extension version "${version}". Expected Firefox-compatible numeric MAJOR.MINOR.PATCH (X.Y.Z) with 1-9 digit segments and no leading zeros.`
		)
	}
	return version
}

function getXpiFilename(version) {
	assertValidVersion(version)
	return `${ARTIFACT_PREFIX}${version}${ARTIFACT_SUFFIX}`
}

function getSignedXpiFilename(version) {
	assertValidVersion(version)
	return `${ARTIFACT_PREFIX}${version}${SIGNED_ARTIFACT_SUFFIX}`
}

function getSourceArchiveFilename(version) {
	assertValidVersion(version)
	return `${ARTIFACT_PREFIX}${version}${SOURCE_ARCHIVE_SUFFIX}`
}

function readManifestMetadata(manifestPath = DEFAULT_MANIFEST_PATH) {
	const raw = fs.readFileSync(manifestPath, 'utf-8')
	const parsed = CSON.parseCSONString(raw, { filename: manifestPath })
	if (parsed instanceof Error || !parsed || typeof parsed !== 'object') {
		throw new Error(`Failed to parse manifest "${manifestPath}"${parsed instanceof Error ? `: ${parsed.message}` : ''}`)
	}
	const gecko = (parsed.browser_specific_settings && parsed.browser_specific_settings.gecko) || {}
	const geckoAndroid = (parsed.browser_specific_settings && parsed.browser_specific_settings.gecko_android) || {}
	const version = assertValidVersion(parsed.version)
	if (typeof gecko.id !== 'string' || !gecko.id.trim()) {
		throw new Error(`Missing browser_specific_settings.gecko.id in ${manifestPath}.`)
	}
	return {
		version,
		id: gecko.id.trim(),
		strictMinVersion: typeof gecko.strict_min_version === 'string' ? gecko.strict_min_version.trim() : null,
		androidStrictMinVersion: typeof geckoAndroid.strict_min_version === 'string' ? geckoAndroid.strict_min_version.trim() : null,
		updateUrl: typeof gecko.update_url === 'string' ? gecko.update_url.trim() : null,
		dataCollectionPermissions: gecko.data_collection_permissions || null,
	}
}

function computeFileSha256(filePath) {
	const buf = fs.readFileSync(filePath)
	return `sha256:${crypto.createHash('sha256').update(buf).digest('hex')}`
}

function buildUpdatesManifest({
	addonId,
	version,
	updateLink,
	updateHash,
	strictMinVersion,
	existingManifest = null,
}) {
	if (typeof addonId !== 'string' || !addonId.trim()) {
		throw new Error('addonId must be a non-empty string.')
	}
	assertValidVersion(version)
	if (typeof updateLink !== 'string' || !updateLink.startsWith('https://')) {
		throw new Error(`updateLink must be an https:// URL (received "${updateLink}").`)
	}
	if (typeof updateHash !== 'string' || !/^sha(?:256|512):[0-9a-f]{64,128}$/i.test(updateHash)) {
		throw new Error(`Invalid updateHash "${updateHash}". Expected "sha256:<hex>" or "sha512:<hex>".`)
	}

	const entry = {
		version,
		update_link: updateLink,
		update_hash: updateHash.toLowerCase(),
	}
	if (strictMinVersion) {
		entry.applications = {
			gecko: {
				strict_min_version: strictMinVersion,
			},
		}
	}

	const prevUpdates = Array.isArray(existingManifest?.addons?.[addonId]?.updates)
		? existingManifest.addons[addonId].updates.filter(item => item && item.version !== version)
		: []

	return {
		addons: {
			[addonId]: {
				updates: [...prevUpdates, entry],
			},
		},
	}
}

function writeUpdatesManifest({
	xpiPath,
	updateLink,
	outPath = path.join(ROOT, 'updates.json'),
	existingPath = null,
	manifestPath = DEFAULT_MANIFEST_PATH,
}) {
	const meta = readManifestMetadata(manifestPath)
	let existingManifest = null
	if (existingPath && fs.existsSync(existingPath)) {
		try {
			existingManifest = JSON.parse(fs.readFileSync(existingPath, 'utf-8'))
		} catch {
			existingManifest = null
		}
	}
	const manifest = buildUpdatesManifest({
		addonId: meta.id,
		version: meta.version,
		updateLink,
		updateHash: computeFileSha256(xpiPath),
		strictMinVersion: meta.strictMinVersion,
		existingManifest,
	})
	fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true })
	fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n', 'utf-8')
	return manifest
}

function readManifestVersion(manifestPath = DEFAULT_MANIFEST_PATH) {
	const raw = fs.readFileSync(manifestPath, 'utf-8')
	const match = raw.match(MANIFEST_VERSION_LINE_RE)
	if (!match) {
		throw new Error(`Could not find a "version" field in ${manifestPath}.`)
	}
	return assertValidVersion(match[3])
}

function updateManifestVersion(newVersion, manifestPath = DEFAULT_MANIFEST_PATH) {
	assertValidVersion(newVersion)
	const raw = fs.readFileSync(manifestPath, 'utf-8')
	if (!MANIFEST_VERSION_LINE_RE.test(raw)) {
		throw new Error(`Could not find a "version" field in ${manifestPath}.`)
	}
	const updated = raw.replace(MANIFEST_VERSION_LINE_RE, `$1$2${newVersion}$2$4`)
	fs.writeFileSync(manifestPath, updated, 'utf-8')
	return newVersion
}

function stripHtmlComments(markdown) {
	let previous
	let current = markdown
	do {
		previous = current
		current = current.replace(/<!--[\s\S]*?-->/g, '')
	} while (current !== previous)
	return current
}

function parseChangelog(markdown) {
	const cleaned = stripHtmlComments(String(markdown || ''))
	const lines = cleaned.split(/\r?\n/)
	const releases = []
	let currentRelease = null
	let currentSection = null

	for (const line of lines) {
		const releaseMatch = line.match(RELEASE_HEADING_RE)
		if (releaseMatch) {
			currentRelease = {
				version: releaseMatch[1].trim(),
				date: releaseMatch[2] ? releaseMatch[2].trim() : null,
				sections: [],
			}
			releases.push(currentRelease)
			currentSection = null
			continue
		}

		if (!currentRelease) continue

		const sectionMatch = line.match(SECTION_HEADING_RE)
		if (sectionMatch) {
			currentSection = {
				title: sectionMatch[1].trim(),
				items: [],
			}
			currentRelease.sections.push(currentSection)
			continue
		}

		const bulletMatch = line.match(BULLET_RE)
		if (bulletMatch) {
			if (!currentSection) {
				currentSection = { title: '', items: [] }
				currentRelease.sections.push(currentSection)
			}
			currentSection.items.push(bulletMatch[1].trim())
			continue
		}

		const contMatch = line.match(CONTINUATION_RE)
		if (contMatch && currentSection && currentSection.items.length > 0) {
			const idx = currentSection.items.length - 1
			currentSection.items[idx] += ' ' + contMatch[1].trim()
		}
	}

	const normalizedReleases = releases
		.map(release => ({
			version: release.version,
			date: release.date,
			sections: release.sections.filter(s => s.items.length > 0),
		}))
		.filter(release => {
			if (release.version.toLowerCase() === 'unreleased') {
				return release.sections.length > 0
			}
			return true
		})

	return { releases: normalizedReleases }
}

function parseChangelogFile(changelogPath = DEFAULT_CHANGELOG_PATH) {
	const raw = fs.readFileSync(changelogPath, 'utf-8')
	return parseChangelog(raw)
}

function writeChangelogJson(
	changelogPath = DEFAULT_CHANGELOG_PATH,
	outPath = DEFAULT_CHANGELOG_JSON_PATH
) {
	const data = parseChangelogFile(changelogPath)
	fs.mkdirSync(path.dirname(outPath), { recursive: true })
	fs.writeFileSync(outPath, JSON.stringify(data, null, '\t') + '\n', 'utf-8')
	return data
}

function extractReleaseNotes(markdown, version) {
	assertValidVersion(version)
	const cleaned = stripHtmlComments(String(markdown || ''))
	const lines = cleaned.split(/\r?\n/)
	let capturing = false
	const bodyLines = []

	for (const line of lines) {
		const releaseMatch = line.match(RELEASE_HEADING_RE)
		if (releaseMatch) {
			if (capturing) break
			if (releaseMatch[1].trim() === version) {
				capturing = true
			}
			continue
		}
		if (capturing) {
			bodyLines.push(line)
		}
	}

	if (!capturing) {
		throw new Error(
			`CHANGELOG.md is missing a "## [${version}]" section.`
		)
	}

	const trimmed = bodyLines.join('\n').trim()
	if (!trimmed || !/^[-*]\s+\S/m.test(trimmed)) {
		throw new Error(
			`CHANGELOG.md section "## [${version}]" must contain at least one bullet entry.`
		)
	}

	return trimmed
}

function extractReleaseNotesFromFile(version, changelogPath = DEFAULT_CHANGELOG_PATH) {
	const raw = fs.readFileSync(changelogPath, 'utf-8')
	return extractReleaseNotes(raw, version)
}

function main(argv) {
	const [command, ...args] = argv
	switch (command) {
		case 'version': {
			console.log(readManifestVersion(args[0] || DEFAULT_MANIFEST_PATH))
			return
		}
		case 'xpi-name': {
			const version = args[0] ? assertValidVersion(args[0]) : readManifestVersion()
			console.log(getXpiFilename(version))
			return
		}
		case 'signed-xpi-name': {
			const version = args[0] ? assertValidVersion(args[0]) : readManifestVersion()
			console.log(getSignedXpiFilename(version))
			return
		}
		case 'source-zip-name': {
			const version = args[0] ? assertValidVersion(args[0]) : readManifestVersion()
			console.log(getSourceArchiveFilename(version))
			return
		}
		case 'addon-id': {
			console.log(readManifestMetadata(args[0] || DEFAULT_MANIFEST_PATH).id)
			return
		}
		case 'min-version': {
			console.log(readManifestMetadata(args[0] || DEFAULT_MANIFEST_PATH).strictMinVersion || '')
			return
		}
		case 'build-updates': {
			const [xpiPath, updateLink, outPath, existingPath] = args
			if (!xpiPath || !updateLink) {
				throw new Error('Usage: release-meta.cjs build-updates <signedXpiPath> <httpsUpdateLink> [outPath] [existingUpdatesJson]')
			}
			writeUpdatesManifest({
				xpiPath,
				updateLink,
				outPath: outPath || path.join(ROOT, 'updates.json'),
				existingPath: existingPath || null,
			})
			return
		}
		case 'set-version': {
			if (!args[0]) throw new Error('Usage: release-meta.cjs set-version <X.Y.Z>')
			const version = updateManifestVersion(args[0], args[1] || DEFAULT_MANIFEST_PATH)
			console.log(version)
			return
		}
		case 'check-changelog': {
			const version = args[0] ? assertValidVersion(args[0]) : readManifestVersion()
			extractReleaseNotesFromFile(version, args[1] || DEFAULT_CHANGELOG_PATH)
			console.log(`CHANGELOG.md entry verified for ${version}`)
			return
		}
		case 'notes': {
			const version = args[0] ? assertValidVersion(args[0]) : readManifestVersion()
			console.log(extractReleaseNotesFromFile(version, args[1] || DEFAULT_CHANGELOG_PATH))
			return
		}
		case 'build-changelog': {
			const outPath = args[0] || DEFAULT_CHANGELOG_JSON_PATH
			writeChangelogJson(DEFAULT_CHANGELOG_PATH, outPath)
			return
		}
		default:
			throw new Error(
				'Unknown command. Expected one of: version, xpi-name, signed-xpi-name, source-zip-name, addon-id, min-version, set-version, check-changelog, notes, build-changelog, build-updates'
			)
	}
}

if (require.main === module) {
	try {
		main(process.argv.slice(2))
	} catch (error) {
		console.error(error && error.message ? error.message : String(error))
		process.exit(1)
	}
}

module.exports = {
	VERSION_RE,
	ARTIFACT_PREFIX,
	ARTIFACT_SUFFIX,
	SIGNED_ARTIFACT_SUFFIX,
	SOURCE_ARCHIVE_SUFFIX,
	isValidVersion,
	assertValidVersion,
	getXpiFilename,
	getSignedXpiFilename,
	getSourceArchiveFilename,
	readManifestVersion,
	readManifestMetadata,
	updateManifestVersion,
	computeFileSha256,
	buildUpdatesManifest,
	writeUpdatesManifest,
	parseChangelog,
	parseChangelogFile,
	writeChangelogJson,
	extractReleaseNotes,
	extractReleaseNotesFromFile,
}
