import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
	PANEL_FILTER_HISTORY_MAX,
	filterHistorySuggestions,
	matchesTaskFilter,
	matchesTaskKeywords,
	matchesTaskState,
	normalizeFilterHistory,
	parseFilterKeywords,
	recordFilterHistory,
	removeFilterHistoryEntry,
} from '../../src/panel/panel-filter.js'

describe('panel keyword filter helpers', () => {
	it('parses whitespace-separated lowercase keywords', () => {
		assert.deepEqual(parseFilterKeywords(''), [])
		assert.deepEqual(parseFilterKeywords('   \t\n  '), [])
		assert.deepEqual(parseFilterKeywords('  Ubuntu   ISO\t24.04  '), ['ubuntu', 'iso', '24.04'])
	})

	it('matches tasks with case-insensitive AND semantics across filename and url', () => {
		const task = {
			filename: 'Ubuntu-24.04-Desktop.iso',
			url: 'https://releases.ubuntu.com/noble/ubuntu-24.04.iso',
		}
		assert.equal(matchesTaskKeywords(task, []), true)
		assert.equal(matchesTaskKeywords(task, ['ubuntu', 'iso']), true)
		assert.equal(matchesTaskKeywords(task, ['desktop', 'noble']), true)
		assert.equal(matchesTaskKeywords(task, ['ubuntu', 'fedora']), false)
		assert.equal(matchesTaskKeywords({}, ['ubuntu']), false)
		assert.equal(matchesTaskKeywords({}, []), true)
	})

	it('normalizes raw history entries, deduplicates case-insensitively, and caps length', () => {
		const normalized = normalizeFilterHistory([
			'  Alpha  ',
			'',
			'   ',
			42,
			null,
			'alpha',
			'Beta',
			'BETA',
			'Gamma',
		])
		assert.deepEqual(normalized, ['Alpha', 'Beta', 'Gamma'])

		const many = Array.from({ length: 30 }, (_, i) => `item-${i}`)
		const capped = normalizeFilterHistory(many)
		assert.equal(capped.length, PANEL_FILTER_HISTORY_MAX)
		assert.equal(capped[0], 'item-0')
		assert.equal(capped[PANEL_FILTER_HISTORY_MAX - 1], 'item-19')
	})

	it('records new queries at the front, moves case-insensitive duplicates, and ignores blank queries', () => {
		let history: string[] = []
		history = recordFilterHistory(history, '   ')
		assert.deepEqual(history, [])

		history = recordFilterHistory(history, 'ubuntu iso')
		history = recordFilterHistory(history, 'debian')
		history = recordFilterHistory(history, '  UBUNTU ISO  ')
		assert.deepEqual(history, ['UBUNTU ISO', 'debian'])

		const full = Array.from({ length: 20 }, (_, i) => `q${i}`)
		const updated = recordFilterHistory(full, 'newest')
		assert.equal(updated.length, 20)
		assert.equal(updated[0], 'newest')
		assert.equal(updated[19], 'q18')
	})

	it('removes individual entries case-insensitively', () => {
		const history = ['Ubuntu ISO', 'Debian', 'Fedora']
		assert.deepEqual(removeFilterHistoryEntry(history, 'ubuntu iso'), ['Debian', 'Fedora'])
		assert.deepEqual(removeFilterHistoryEntry(history, 'missing'), history)
		assert.deepEqual(removeFilterHistoryEntry(history, '   '), history)
	})

	it('filters history suggestions with case-insensitive AND matching', () => {
		const history = ['Ubuntu 24.04 ISO', 'Debian 12 ISO', 'Ubuntu Server']
		assert.deepEqual(filterHistorySuggestions(history, ''), history)
		assert.deepEqual(filterHistorySuggestions(history, 'ubuntu'), [
			'Ubuntu 24.04 ISO',
			'Ubuntu Server',
		])
		assert.deepEqual(filterHistorySuggestions(history, 'iso 24'), ['Ubuntu 24.04 ISO'])
		assert.deepEqual(filterHistorySuggestions(history, 'arch'), [])
	})

	it('matches task states with active grouping downloading, saving, and queued', () => {
		assert.equal(matchesTaskState(undefined, 'all'), true)
		assert.equal(matchesTaskState(undefined, 'active'), false)
		assert.equal(matchesTaskState('downloading', 'all'), true)
		assert.equal(matchesTaskState('downloading', 'active'), true)
		assert.equal(matchesTaskState('saving', 'active'), true)
		assert.equal(matchesTaskState('queued', 'active'), true)
		assert.equal(matchesTaskState('paused', 'active'), false)
		assert.equal(matchesTaskState('completed', 'active'), false)
		assert.equal(matchesTaskState('failed', 'active'), false)

		assert.equal(matchesTaskState('paused', 'paused'), true)
		assert.equal(matchesTaskState('failed', 'paused'), false)
		assert.equal(matchesTaskState('completed', 'completed'), true)
		assert.equal(matchesTaskState('failed', 'failed'), true)
	})

	it('combines state and keyword filters with logical AND', () => {
		const task = {
			filename: 'Ubuntu-24.04-Desktop.iso',
			url: 'https://releases.ubuntu.com/noble/ubuntu-24.04.iso',
			state: 'failed' as const,
		}
		assert.equal(matchesTaskFilter(task, [], 'all'), true)
		assert.equal(matchesTaskFilter(task, ['ubuntu'], 'failed'), true)
		assert.equal(matchesTaskFilter(task, ['ubuntu', 'iso'], 'all'), true)
		assert.equal(matchesTaskFilter(task, ['ubuntu'], 'active'), false)
		assert.equal(matchesTaskFilter(task, ['fedora'], 'failed'), false)
		assert.equal(matchesTaskFilter(task, ['ubuntu'], 'completed'), false)
	})
})
