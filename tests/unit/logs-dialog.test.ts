import { it } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv } from '../helpers/webext-env.js'
import { Deferred } from '../../src/util/promise.js'

it('does not poll the same log offset while the first load is pending', async t => {
	const originals = { document, location, setInterval }
	const sendMessage = webextEnv.browser.runtime.sendMessage
	t.after(() => {
		Object.assign(globalThis, originals)
		webextEnv.browser.runtime.sendMessage = sendMessage
	})

	const rows: unknown[] = []
	const elements = {
		'log-tbody': {
			get childElementCount() { return rows.length },
			append: (row: unknown) => { rows.push(row) },
		},
		'table-container': { scrollTop: 0, scrollHeight: 0, clientHeight: 0 },
		'raw-data': { addEventListener() { } },
	}
	let tick!: () => void
	Object.assign(globalThis, {
		location: new URL('moz-extension://test/dialog/logs.html?id=7'),
		document: {
			querySelectorAll: () => [],
			getElementById: (id: keyof typeof elements) => elements[id],
			createElement: () => ({ classList: { add() { } }, append() { } }),
		},
		setInterval: (callback: () => void) => { tick = callback; return 1 },
	})

	const entry = { level: 'info', date: new Date(), message: 'first entry', line: '' }
	const firstLoad = new Deferred<typeof entry[]>()
	const offsets: number[] = []
	webextEnv.browser.runtime.sendMessage = async message => {
		if (message.name !== 'getTaskLog') return sendMessage(message)
		const [, offset] = message.args
		offsets.push(offset)
		return offset === 0 ? firstLoad.promise : []
	}

	await import('../../src/dialog/logs.js')
	tick()
	assert.deepEqual(offsets, [0])

	firstLoad.resolve([entry])
	await new Promise(resolve => setTimeout(resolve, 0))
	tick()
	assert.deepEqual(offsets, [0, 1])
	assert.equal(rows.length, 1)
})
