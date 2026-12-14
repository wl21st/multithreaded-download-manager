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
			assert.equal(
				releaseMeta.getSignedXpiFilename('3.3.0'),
				'multithreaded-download-manager-3.3.0-signed.xpi'
			)
			assert.equal(
				releaseMeta.getSourceArchiveFilename('3.3.0'),
				'multithreaded-download-manager-3.3.0-source.zip'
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

	describe('Firefox distribution metadata and updates.json generation', () => {
		it('reads repository manifest metadata with UUID id, update_url, and data_collection_permissions', () => {
			const meta = releaseMeta.readManifestMetadata()
			assert.match(meta.id, /^\{[0-9a-f-]{36}\}$/)
			assert.equal(meta.strictMinVersion, '140.0')
			assert.equal(meta.androidStrictMinVersion, '142.0')
			assert.match(meta.updateUrl, /^https:\/\/github\.com\/.+\/releases\/latest\/download\/updates\.json$/)
			assert.deepEqual(meta.dataCollectionPermissions, { required: ['none'] })
		})

		it('builds and writes Firefox updates.json preserving prior versions and deduplicating repeats', () => {
			const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdm-updates-'))
			try {
				const fakeXpi = path.join(tmpDir, 'addon.xpi')
				fs.writeFileSync(fakeXpi, Buffer.from('signed-xpi-bytes'))
				const existingPath = path.join(tmpDir, 'prev-updates.json')
				const meta = releaseMeta.readManifestMetadata()
				fs.writeFileSync(
					existingPath,
					JSON.stringify({
						addons: {
							[meta.id]: {
								updates: [
									{
										version: '3.8.2',
										update_link: 'https://github.com/wl21st/multithreaded-download-manager/releases/download/v3.8.2/old.xpi',
										update_hash: 'sha256:' + 'a'.repeat(64),
									},
									{
										version: meta.version,
										update_link: 'https://github.com/wl21st/multithreaded-download-manager/releases/download/v0/stale.xpi',
										update_hash: 'sha256:' + 'b'.repeat(64),
									},
								],
							},
						},
					}),
					'utf-8'
				)

				const outPath = path.join(tmpDir, 'updates.json')
				const link = `https://github.com/wl21st/multithreaded-download-manager/releases/download/v${meta.version}/multithreaded-download-manager-${meta.version}-signed.xpi`
				const written = releaseMeta.writeUpdatesManifest({
					xpiPath: fakeXpi,
					updateLink: link,
					outPath,
					existingPath,
				})

				const updates = written.addons[meta.id].updates
				assert.equal(updates.length, 2)
				assert.equal(updates[0].version, '3.8.2')
				assert.equal(updates[1].version, meta.version)
				assert.equal(updates[1].update_link, link)
				assert.equal(updates[1].update_hash, releaseMeta.computeFileSha256(fakeXpi))
				assert.deepEqual(updates[1].applications, {
					gecko: { strict_min_version: meta.strictMinVersion },
				})
				assert.deepEqual(JSON.parse(fs.readFileSync(outPath, 'utf-8')), written)
			} finally {
				fs.rmSync(tmpDir, { recursive: true, force: true })
			}
		})

		it('rejects non-HTTPS update_link and malformed update_hash', () => {
			assert.throws(
				() => releaseMeta.buildUpdatesManifest({
					addonId: '{832f2e61-eeb8-427e-9d2c-fb2f31460026}',
					version: '3.8.3',
					updateLink: 'http://example.com/a.xpi',
					updateHash: 'sha256:' + '0'.repeat(64),
				}),
				/https:\/\//
			)
			assert.throws(
				() => releaseMeta.buildUpdatesManifest({
					addonId: '{832f2e61-eeb8-427e-9d2c-fb2f31460026}',
					version: '3.8.3',
					updateLink: 'https://example.com/a.xpi',
					updateHash: 'md5:1234',
				}),
				/Invalid updateHash/
			)
		})
	})
})
