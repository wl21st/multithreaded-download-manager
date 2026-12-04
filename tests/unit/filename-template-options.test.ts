import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
	bindFilenameTemplateOptions,
	renderFilenameTemplatePreview,
} from '../../src/options/filename-template-options.js'

class MiniNode {
	value = ''
	textContent = ''
	focused = false
	private listeners = new Map<string, (() => void)[]>()

	addEventListener(type: string, fn: () => void) {
		const list = this.listeners.get(type) || []
		list.push(fn)
		this.listeners.set(type, list)
	}

	dispatch(type: string) {
		for (const fn of this.listeners.get(type) || []) fn()
	}

	focus() {
		this.focused = true
	}
}

describe('src/options/filename-template-options.ts & options.pug', () => {
	it('renders deterministic previews for default, preset, custom, and missing-title modes', () => {
		assert.deepEqual(
			renderFilenameTemplatePreview('', 'strip', 'win'),
			{ withTitle: 'archive.zip', withoutTitle: 'archive.zip' }
		)
		assert.deepEqual(
			renderFilenameTemplatePreview('%title - *name*', 'strip', 'win'),
			{ withTitle: 'Example Page - archive.zip', withoutTitle: 'archive.zip' }
		)
		assert.deepEqual(
			renderFilenameTemplatePreview('[%title] *name*', 'empty', 'win'),
			{ withTitle: '[Example Page] archive.zip', withoutTitle: '[] archive.zip' }
		)
		assert.deepEqual(
			renderFilenameTemplatePreview('*host*/*name*', 'strip', 'win'),
			{ withTitle: 'example.com/archive.zip', withoutTitle: 'example.com/archive.zip' }
		)
	})

	it('syncs preset selector, editable pattern input, missing-title mode, and preview bidirectionally', () => {
		const presetSelect = new MiniNode()
		const patternInput = new MiniNode()
		const missingTitleSelect = new MiniNode()
		const previewEl = new MiniNode()

		patternInput.value = '*name*'
		missingTitleSelect.value = 'strip'

		const saved: string[] = []
		bindFilenameTemplateOptions(
			{
				presetSelect: presetSelect as any,
				patternInput: patternInput as any,
				missingTitleSelect: missingTitleSelect as any,
				previewEl: previewEl as any,
			},
			value => { saved.push(value) },
			() => 'win',
		)

		assert.equal(presetSelect.value, 'default')
		assert.equal(previewEl.textContent, 'archive.zip')

		// Choosing a built-in preset updates patternInput, persists value, and refreshes preview
		presetSelect.value = 'titleFolder'
		presetSelect.dispatch('change')
		assert.equal(patternInput.value, '%title/*name*')
		assert.deepEqual(saved, ['%title/*name*'])
		assert.equal(previewEl.textContent, 'Example Page/archive.zip  |  archive.zip')

		// Editing custom pattern switches preset selector to custom and updates preview
		patternInput.value = '%title_*base**ext*'
		patternInput.dispatch('input')
		assert.equal(presetSelect.value, 'custom')
		assert.equal(previewEl.textContent, 'Example Page_archive.zip  |  archive.zip')

		// Typing a built-in preset pattern selects the matching preset
		patternInput.value = '*host*/*name*'
		patternInput.dispatch('input')
		assert.equal(presetSelect.value, 'hostFolder')
		assert.equal(previewEl.textContent, 'example.com/archive.zip')

		// Selecting Custom focuses patternInput without overwriting user text
		presetSelect.value = 'custom'
		presetSelect.dispatch('change')
		assert.equal(patternInput.focused, true)
		assert.equal(patternInput.value, '*host*/*name*')

		// Clearing pattern input reverts preview to built-in *name* default
		patternInput.value = ''
		patternInput.dispatch('input')
		assert.equal(presetSelect.value, 'default')
		assert.equal(previewEl.textContent, 'archive.zip')
	})

	it('exposes filename template presets, pattern input, missing-title mode, and preview in options.pug', () => {
		const here = path.dirname(fileURLToPath(import.meta.url))
		const repoRoot = fs.existsSync(path.resolve(here, '../../src/options/options.pug'))
			? path.resolve(here, '../..')
			: path.resolve(here, '../../..')
		const optionsPug = fs.readFileSync(path.join(repoRoot, 'src/options/options.pug'), 'utf-8')

		for (const expected of [
			'select#filename-template-preset',
			"option(value='default'",
			"option(value='titlePrefix'",
			"option(value='titleFolder'",
			"option(value='hostFolder'",
			"option(value='datePrefix'",
			"option(value='dateFolder'",
			"option(value='custom'",
			"input#filename-template-pattern(type='text' data-key='filenameTemplate'",
			"select#filename-missing-title-mode(data-key='filenameMissingTitleMode'",
			"option(value='strip'",
			"option(value='empty'",
			'code#filename-template-preview',
		]) {
			assert.ok(optionsPug.includes(expected), `Expected options.pug to include ${expected}`)
		}
	})
})
