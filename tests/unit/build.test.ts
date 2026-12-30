import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import process from 'node:process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const buildMod = require(path.join(repoRoot, 'build.js'))

function createFixture(rootDir: string) {
	const srcDir = path.join(rootDir, 'src')
	const distDir = path.join(rootDir, 'dist')
	const dtsPath = path.join(rootDir, 'typings/generated/messages.d.ts')
	const changelogPath = path.join(rootDir, 'CHANGELOG.md')

	fs.mkdirSync(path.join(srcDir, '_locales/en'), { recursive: true })
	fs.mkdirSync(path.join(srcDir, 'common'), { recursive: true })
	fs.mkdirSync(path.join(srcDir, 'panel'), { recursive: true })
	fs.mkdirSync(path.join(srcDir, 'icons'), { recursive: true })

	fs.writeFileSync(
		changelogPath,
		[
			'## [1.2.3] - 2026-12-03',
			'',
			'### Added',
			'- Fixture release.',
			'',
			'## [1.2.2] - 2026-12-02',
			'',
			'### Fixed',
			'- Previous fixture release.',
			'',
		].join('\n'),
		'utf-8'
	)
	fs.writeFileSync(
		path.join(srcDir, 'manifest.cson'),
		[
			'manifest_version: 2',
			"name: '__MSG_extensionName__'",
			"version: '1.2.3'",
			'icons:',
			"  '48': 'icons/icon.svg'",
			'browser_action:',
			"  default_popup: 'panel/panel.html'",
			"default_locale: 'en'",
		].join('\n') + '\n',
		'utf-8'
	)
	fs.writeFileSync(
		path.join(srcDir, '_locales/en/messages.cson'),
		"extensionName:\n\tmessage: 'MDM Fixture'\n",
		'utf-8'
	)
	fs.writeFileSync(path.join(srcDir, 'icons/icon.svg'), '<svg/>', 'utf-8')
	fs.writeFileSync(
		path.join(srcDir, 'common/base.i.pug'),
		'doctype html\nhtml\n\tbody\n\t\tblock body\n',
		'utf-8'
	)
	fs.writeFileSync(
		path.join(srcDir, 'panel/panel.pug'),
		'extends ../common/base.i.pug\nappend body\n\t#app Initial\n',
		'utf-8'
	)
	fs.writeFileSync(
		path.join(srcDir, 'panel/panel.styl'),
		'#app\n\tcolor #123456\n',
		'utf-8'
	)

	return { srcDir, distDir, dtsPath, changelogPath }
}

async function waitFor(
	predicate: () => boolean,
	flushFn?: () => Promise<void>,
	timeoutMs = 4000
): Promise<void> {
	const deadline = Date.now() + timeoutMs
	while (Date.now() < deadline) {
		if (flushFn) await flushFn()
		if (predicate()) return
		await new Promise(r => setTimeout(r, 30))
	}
	if (flushFn) await flushFn()
	assert.equal(predicate(), true, 'Timed out waiting for condition')
}

describe('build.js', () => {
	describe('runCommand', () => {
		it('resolves when child exits with code 0', async () => {
			await buildMod.runCommand(process.execPath, ['-e', 'process.exit(0)'])
		})

		it('rejects on nonzero exit code', async () => {
			await assert.rejects(
				() => buildMod.runCommand(process.execPath, ['-e', 'process.exit(2)']),
				/exited with code 2/
			)
		})

		it('rejects when child terminates by signal', async () => {
			await assert.rejects(
				() => buildMod.runCommand(process.execPath, ['-e', 'process.kill(process.pid, "SIGTERM")']),
				/terminated by signal SIGTERM/
			)
		})

		it('rejects on spawn error', async () => {
			await assert.rejects(
				() => buildMod.runCommand('nonexistent-command-mdm-test-binary', []),
				/ENOENT/
			)
		})
	})

	describe('in-process compiler error propagation', () => {
		it('rejects on invalid CSON, Stylus, and Pug inputs', async () => {
			const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdm-build-compile-'))
			try {
				const badCson = path.join(tmpDir, 'bad.cson')
				fs.writeFileSync(badCson, 'key: [unclosed\n', 'utf-8')
				await assert.rejects(
					() => buildMod.compileCson(badCson, path.join(tmpDir, 'bad.json')),
					/Failed to parse CSON/
				)

				const badStyl = path.join(tmpDir, 'bad.styl')
				fs.writeFileSync(badStyl, 'body {\n  color:\n', 'utf-8')
				await assert.rejects(
					() => buildMod.compileStylus(badStyl, path.join(tmpDir, 'bad.css'))
				)

				const badPug = path.join(tmpDir, 'bad.pug')
				fs.writeFileSync(badPug, 'div(\n', 'utf-8')
				await assert.rejects(
					() => buildMod.compilePug(badPug, path.join(tmpDir, 'bad.html'))
				)
			} finally {
				fs.rmSync(tmpDir, { recursive: true, force: true })
			}
		})

		it('compiles UI stylesheets without runtime CSS @import waterfalls and orders head preload assets', async () => {
			const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdm-build-ui-'))
			try {
				for (const rel of [
					'dialog/edit.styl',
					'dialog/create.styl',
					'dialog/logs.styl',
					'options/custom-css.styl',
					'options/options.styl',
					'panel/panel.styl',
				]) {
					const outCss = path.join(tmpDir, rel.replace(/\.styl$/, '.css'))
					await buildMod.compileStylus(path.join(repoRoot, 'src', rel), outCss)
					const css = fs.readFileSync(outCss, 'utf-8')
					assert.equal(/@import\b/i.test(css), false, `unexpected @import in ${rel}`)
				}

				const editHtmlOut = path.join(tmpDir, 'edit.html')
				await buildMod.compilePug(path.join(repoRoot, 'src/dialog/edit.pug'), editHtmlOut)
				const editHtml = fs.readFileSync(editHtmlOut, 'utf-8')
				const commonIdx = editHtml.indexOf('/common/common.css')
				const formIdx = editHtml.indexOf('task-form.css')
				const editIdx = editHtml.indexOf('edit.css')
				const preloadIdx = editHtml.indexOf('/common/theme-preload.js')
				assert.ok(commonIdx !== -1 && formIdx > commonIdx && editIdx > formIdx && preloadIdx > editIdx)
				assert.equal(editHtml.includes('disable-custom-css'), false)
				assert.match(editHtml, /<form class="task-form initializing"[^>]* hidden>/)
				assert.match(editHtml, /<button class="submit [^"]+" type="submit" disabled>/)

				const customCssHtmlOut = path.join(tmpDir, 'custom-css.html')
				await buildMod.compilePug(path.join(repoRoot, 'src/options/custom-css.pug'), customCssHtmlOut)
				const customCssHtml = fs.readFileSync(customCssHtmlOut, 'utf-8')
				assert.ok(customCssHtml.includes('name="disable-custom-css"'))
			} finally {
				fs.rmSync(tmpDir, { recursive: true, force: true })
			}
		})
	})

	describe('clean build, verifyDist, packageXpi, and verifyXpi', () => {
		it('cleans stale outputs, skips Pug partials, verifies dist and XPI parity, and catches tampering', async () => {
			const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdm-build-dist-'))
			try {
				const { distDir } = createFixture(tmpDir)
				fs.mkdirSync(distDir, { recursive: true })
				fs.writeFileSync(path.join(distDir, 'stale.txt'), 'stale', 'utf-8')

				const res = await buildMod.buildAll({ rootDir: tmpDir, skipTsc: true })
				assert.equal(res.version, '1.2.3')
				assert.equal(fs.existsSync(path.join(distDir, 'stale.txt')), false)
				assert.equal(fs.existsSync(path.join(distDir, 'common/base.i.html')), false)
				assert.equal(fs.existsSync(path.join(distDir, 'panel/panel.html')), true)
				assert.equal(fs.existsSync(path.join(distDir, 'panel/panel.css')), true)
				assert.equal(fs.existsSync(path.join(distDir, 'changelog.json')), true)
				const changelog = JSON.parse(
					fs.readFileSync(path.join(distDir, 'changelog.json'), 'utf-8')
				) as { releases: Array<{ version: string }> }
				assert.deepEqual(changelog.releases.map(release => release.version), ['1.2.3', '1.2.2'])
				assert.equal(changelog.releases[0].version, res.version)
				assert.equal(fs.existsSync(path.join(tmpDir, 'typings/generated/messages.d.ts')), true)

				const xpiPath = path.join(tmpDir, 'fixture-1.2.3.unsigned.xpi')
				await buildMod.packageXpi({ distDir, xpiPath })
				const entries = await buildMod.listZipEntries(xpiPath)
				assert.equal(entries.includes('manifest.json'), true)
				assert.equal(entries.includes('panel/panel.html'), true)
				assert.equal(entries.includes('common/base.i.html'), false)

				// Tamper with dist: version mismatch
				await assert.rejects(
					() => buildMod.verifyDist(distDir, { expectedVersion: '9.9.9' }),
					/does not match expected/
				)

				// Tamper with dist: unarchived extra file fails verifyXpi
				fs.writeFileSync(path.join(distDir, 'extra.txt'), 'extra', 'utf-8')
				await assert.rejects(
					() => buildMod.verifyXpi(xpiPath, distDir),
					/missing in XPI: extra\.txt/
				)
				fs.unlinkSync(path.join(distDir, 'extra.txt'))

				// Tamper with dist: leaked source or .map file fails verifyDist
				fs.writeFileSync(path.join(distDir, 'leak.ts'), 'export {}\n', 'utf-8')
				await assert.rejects(
					() => buildMod.verifyDist(distDir, { expectedVersion: '1.2.3' }),
					/source-only file leaked/
				)
				fs.unlinkSync(path.join(distDir, 'leak.ts'))

				fs.writeFileSync(path.join(distDir, 'leak.js.map'), '{}', 'utf-8')
				await assert.rejects(
					() => buildMod.verifyDist(distDir, { expectedVersion: '1.2.3', allowSourceMaps: false }),
					/source map leaked/
				)
				fs.unlinkSync(path.join(distDir, 'leak.js.map'))

				// Tamper with dist: invalid locale JSON fails verifyDist
				fs.writeFileSync(path.join(distDir, '_locales/en/messages.json'), '{bad', 'utf-8')
				await assert.rejects(
					() => buildMod.verifyDist(distDir, { expectedVersion: '1.2.3' }),
					/invalid locale JSON/
				)

				// Tamper with dist: missing manifest-referenced icon fails verifyDist
				fs.unlinkSync(path.join(distDir, 'icons/icon.svg'))
				await assert.rejects(
					() => buildMod.verifyDist(distDir, { expectedVersion: '1.2.3' }),
					/icons\/icon\.svg.*missing/
				)
			} finally {
				fs.rmSync(tmpDir, { recursive: true, force: true })
			}
		})
	})

	describe('startWatch', () => {
		it('handles new directories/files, deletions, partial Pug rebuilds, and locale d.ts ordering', async () => {
			const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdm-build-watch-'))
			const { srcDir, distDir, dtsPath } = createFixture(tmpDir)
			const controller = await buildMod.startWatch({
				rootDir: tmpDir,
				skipTsc: true,
				debounceMs: 20,
			})
			try {
				assert.equal(fs.existsSync(dtsPath), true)
				assert.equal(fs.existsSync(path.join(distDir, 'panel/panel.html')), true)

				// FSEvents can drop events for changes made right after the watcher is armed,
				// so retry the sentinel write until the root watcher reports it.
				const readyCson = path.join(srcDir, 'ready.cson')
				const readyJson = path.join(distDir, 'ready.json')
				let armed = false
				for (let attempt = 1; attempt <= 20 && !armed; attempt++) {
					fs.writeFileSync(readyCson, `ready: ${attempt}\n`, 'utf-8')
					const deadline = Date.now() + 250
					while (!armed && Date.now() < deadline) {
						await controller.flush()
						armed = fs.existsSync(readyJson)
						if (!armed) await new Promise(r => setTimeout(r, 20))
					}
				}
				assert.equal(armed, true, 'watcher never reported the sentinel file')
				fs.unlinkSync(readyCson)
				await waitFor(() => !fs.existsSync(readyJson), () => controller.flush())

				// 1. Add a new subdirectory and CSON file
				const newSubDir = path.join(srcDir, 'extra')
				fs.mkdirSync(newSubDir, { recursive: true })
				const newCson = path.join(newSubDir, 'item.cson')
				const newJson = path.join(distDir, 'extra/item.json')
				fs.writeFileSync(newCson, "hello: 'world'\n", 'utf-8')
				await waitFor(() => fs.existsSync(newJson), () => controller.flush())
				assert.deepEqual(JSON.parse(fs.readFileSync(newJson, 'utf-8')), { hello: 'world' })

				// 2. Delete the newly added CSON file -> output removed
				fs.unlinkSync(newCson)
				await waitFor(() => !fs.existsSync(newJson), () => controller.flush())

				// 3. Edit _locales/en/messages.cson -> messages.d.ts updates before/with messages.json
				const localeSrc = path.join(srcDir, '_locales/en/messages.cson')
				const localeDest = path.join(distDir, '_locales/en/messages.json')
				fs.writeFileSync(
					localeSrc,
					"extensionName:\n\tmessage: 'MDM Fixture'\naddedKey:\n\tmessage: 'Added'\n",
					'utf-8'
				)
				await waitFor(() => {
					if (!fs.existsSync(dtsPath) || !fs.existsSync(localeDest)) return false
					return fs.readFileSync(dtsPath, 'utf-8').includes('addedKey: string') &&
						fs.readFileSync(localeDest, 'utf-8').includes('addedKey')
				}, () => controller.flush())
				assert.ok(
					fs.statSync(dtsPath).mtimeMs <= fs.statSync(localeDest).mtimeMs,
					'expected messages.d.ts to be generated before messages.json'
				)

				// 4. Edit Pug partial -> dependent panel/panel.html is re-rendered, partial not emitted
				const partialSrc = path.join(srcDir, 'common/base.i.pug')
				const panelHtml = path.join(distDir, 'panel/panel.html')
				fs.writeFileSync(
					partialSrc,
					"doctype html\nhtml\n\tbody(data-updated='yes')\n\t\tblock body\n",
					'utf-8'
				)
				await waitFor(
					() => fs.readFileSync(panelHtml, 'utf-8').includes('data-updated="yes"'),
					() => controller.flush()
				)
				assert.equal(fs.existsSync(path.join(distDir, 'common/base.i.html')), false)
			} finally {
				await controller.close()
				fs.rmSync(tmpDir, { recursive: true, force: true })
			}
		})
	})
})
