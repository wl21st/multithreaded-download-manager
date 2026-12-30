import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sanitizeFilenamePath } from '../../src/common/filename-sanitize.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const golden = JSON.parse(
	fs.readFileSync(path.join(repoRoot, 'tests/fixtures/filename-sanitize-golden.json'), 'utf-8'),
) as [string, Parameters<typeof sanitizeFilenamePath>[1], string][]

describe('sanitizeFilenamePath characterization', () => {
	it('keeps the exact output for every OS and input in the golden fixture', () => {
		assert.ok(golden.length > 100, 'fixture must cover the OS and input matrix')
		for (const [input, os, expected] of golden) {
			const actual = (() => {
				try { return sanitizeFilenamePath(input, os) } catch (error) { return `THROW:${(error as Error).message}` }
			})()
			assert.equal(actual, expected, `${os} ${JSON.stringify(input.slice(0, 40))}`)
		}
	})

	it('returns Download for an empty or dot-only path', () => {
		assert.equal(sanitizeFilenamePath('', 'mac'), 'Download')
		assert.equal(sanitizeFilenamePath('./.', 'win'), 'Download')
	})

	it('drops traversal segments instead of escaping the destination', () => {
		assert.equal(sanitizeFilenamePath('../../etc/passwd', 'linux'), 'etc/passwd')
		assert.equal(sanitizeFilenamePath('a/../b.txt', 'mac'), 'b.txt')
	})
})
