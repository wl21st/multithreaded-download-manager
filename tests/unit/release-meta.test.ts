import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const releaseMeta = require(path.join(repoRoot, 'scripts/release-meta.cjs'))

describe('scripts/release-meta.cjs', () => {
	describe('version validation and artifact naming', () => {
		it('accepts strict numeric X.Y.Z versions', () => {
			assert.equal(releaseMeta.isValidVersion('0.0.1'), true)
			assert.equal(releaseMeta.isValidVersion('3.3.0'), true)
			assert.equal(releaseMeta.isValidVersion('12.34.567'), true)
			assert.equal(releaseMeta.assertValidVersion('3.3.0'), '3.3.0')
			assert.equal(
				releaseMeta.getXpiFilename('3.3.0'),
				'multithreaded-download-manager-3.3.0.unsigned.xpi'
			)
		})

		it('rejects non-numeric, pre-release, leading-zero, over-long, and malformed versions', () => {
			for (const bad of [
				'3.2b8',
				'3.3.0-beta.1',
				'v3.3.0',
				'3.3',
				'3.3.0.1',
				'03.6.0',
				'3.06.0',
				'3.6.00',
				'1000000000.0.0',
				'',
				'abc',
			]) {
				assert.equal(releaseMeta.isValidVersion(bad), false, `expected ${bad} to be invalid`)
				assert.throws(() => releaseMeta.assertValidVersion(bad), /Invalid extension version/)
				assert.throws(() => releaseMeta.getXpiFilename(bad), /Invalid extension version/)
			}
		})
	})

	describe('manifest version read/update', () => {
		it('reads the repository manifest version as valid X.Y.Z', () => {
			const version = releaseMeta.readManifestVersion()
			assert.equal(releaseMeta.isValidVersion(version), true)
		})

		it('updates a manifest file version and rejects invalid versions', () => {
			const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdm-release-meta-'))
			try {
				const manifestPath = path.join(tmpDir, 'manifest.cson')
				fs.writeFileSync(manifestPath, "name: '__MSG_extensionName__'\nversion: '3.3.0'\n", 'utf-8')
				assert.equal(releaseMeta.readManifestVersion(manifestPath), '3.3.0')

				releaseMeta.updateManifestVersion('3.4.1', manifestPath)
				assert.equal(releaseMeta.readManifestVersion(manifestPath), '3.4.1')
				assert.match(fs.readFileSync(manifestPath, 'utf-8'), /version: '3\.4\.1'/)

				assert.throws(() => releaseMeta.updateManifestVersion('3.4b1', manifestPath), /Invalid extension version/)

				fs.writeFileSync(manifestPath, "version: '3.2b8'\n", 'utf-8')
				assert.throws(() => releaseMeta.readManifestVersion(manifestPath), /Invalid extension version/)
			} finally {
				fs.rmSync(tmpDir, { recursive: true, force: true })
			}
		})
	})

	describe('changelog parsing and release note extraction', () => {
		const sampleChangelog = [
			'# Changelog',
			'',
			'<!--',
			'## [0.0.0] - 2000-01-01',
			'- Comment example should be ignored',
			'-->',
			'',
			'## [Unreleased]',
			'',
			'## [3.3.0] - 2026-12-03',
			'',
			'### Added',
			'- About tab with embedded changelog.',
			'- Versioned XPI packaging',
			'  with Makefile release targets.',
			'',
			'### Fixed',
			'- Preserved Unicode filenames.',
			'',
			'## [3.2.0] - 2026-01-15',
			'',
			'### Changed',
			'- Initial baseline entry.',
			'',
		].join('\n')

		it('parses Keep a Changelog sections into structured releases', () => {
			const parsed = releaseMeta.parseChangelog(sampleChangelog)
			assert.deepEqual(parsed, {
				releases: [
					{
						version: '3.3.0',
						date: '2026-12-03',
						sections: [
							{
								title: 'Added',
								items: [
									'About tab with embedded changelog.',
									'Versioned XPI packaging with Makefile release targets.',
								],
							},
							{
								title: 'Fixed',
								items: ['Preserved Unicode filenames.'],
							},
						],
					},
					{
						version: '3.2.0',
						date: '2026-01-15',
						sections: [
							{
								title: 'Changed',
								items: ['Initial baseline entry.'],
							},
						],
					},
				],
			})
		})

		it('includes Unreleased when it has entries', () => {
			const md = '## [Unreleased]\n\n### Added\n- Pending feature.\n\n## [3.3.0] - 2026-12-03\n### Fixed\n- Bug.\n'
			const parsed = releaseMeta.parseChangelog(md)
			assert.equal(parsed.releases.length, 2)
			assert.equal(parsed.releases[0].version, 'Unreleased')
			assert.equal(parsed.releases[0].date, null)
			assert.deepEqual(parsed.releases[0].sections, [{ title: 'Added', items: ['Pending feature.'] }])
		})

		it('extracts raw Markdown release notes for a specific version', () => {
			const notes = releaseMeta.extractReleaseNotes(sampleChangelog, '3.3.0')
			assert.match(notes, /### Added/)
			assert.match(notes, /- About tab with embedded changelog\./)
			assert.match(notes, /### Fixed/)
			assert.equal(notes.includes('Initial baseline entry.'), false)
		})

		it('throws when a version section is missing or empty', () => {
			assert.throws(
				() => releaseMeta.extractReleaseNotes(sampleChangelog, '9.9.9'),
				/missing a "## \[9\.9\.9\]" section/
			)
			const emptySection = '## [3.4.0] - 2026-12-10\n\n### Added\n\n## [3.3.0] - 2026-12-03\n- Item\n'
			assert.throws(
				() => releaseMeta.extractReleaseNotes(emptySection, '3.4.0'),
				/must contain at least one bullet entry/
			)
		})

		it('verifies the repository CHANGELOG.md matches the current manifest version', () => {
			const version = releaseMeta.readManifestVersion()
			const notes = releaseMeta.extractReleaseNotesFromFile(version)
			assert.ok(notes.length > 0)
		})
	})
})
