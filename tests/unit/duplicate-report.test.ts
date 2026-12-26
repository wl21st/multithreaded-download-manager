import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import '../helpers/webext-env.js'
import { summarizeDuplicateSkips, formatDuplicateSkipMessage, formatEntryLabel } from '../../src/common/duplicate-report.js'
import type { DuplicateReason } from '../../src/common/task-data.js'

describe('duplicate skip reporting', () => {
	it('keeps in-flight and retained-completion as separate reason groups', () => {
		const lines = summarizeDuplicateSkips([[{ kind: 'in-flight' }, { kind: 'retained-completion' }]])
		assert.equal(lines.length, 2)
		assert.notEqual(lines[0], lines[1])
	})

	it('formats a dialog label as the URL, a separator, and the detail', () => {
		assert.equal(formatEntryLabel('https://cdn.example/a.bin', 'Paused; Downloaded'),
			'https://cdn.example/a.bin — Paused; Downloaded')
	})

	it('counts an entry once per distinct reason group and keeps the total per entry', () => {
		const paused: DuplicateReason = { kind: 'task', state: 'paused' }
		const downloaded: DuplicateReason = { kind: 'history', status: 'downloaded' }
		const entries: DuplicateReason[][] = [
			[paused, downloaded, paused],
			[downloaded],
			[{ kind: 'in-flight' }],
		]
		const lines = summarizeDuplicateSkips(entries)
		assert.deepEqual(lines, [
			'Paused in the download list: 1 URL(s)',
			'Download history: Downloaded: 2 URL(s)',
			'Another entry with this URL is being added: 1 URL(s)',
		])

		const message = formatDuplicateSkipMessage(entries)
		assert.match(message, /^Skipped 3 duplicate download URL\(s\)\./)
		assert.equal(/https?:\/\//.test(message), false)
	})
})
