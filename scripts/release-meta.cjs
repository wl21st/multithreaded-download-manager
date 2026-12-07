'use strict'

const fs = require('fs')
const path = require('path')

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
	return markdown.replace(/<!--[\s\S]*?-->/g, '')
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
				'Unknown command. Expected one of: version, xpi-name, set-version, check-changelog, notes, build-changelog'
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
	isValidVersion,
	assertValidVersion,
	getXpiFilename,
	readManifestVersion,
	updateManifestVersion,
	parseChangelog,
	parseChangelogFile,
	writeChangelogJson,
	extractReleaseNotes,
	extractReleaseNotesFromFile,
}
