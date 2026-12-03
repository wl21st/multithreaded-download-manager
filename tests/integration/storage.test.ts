import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { webextEnv } from '../helpers/webext-env.js'
import { SimpleStorage } from '../../src/util/storage.js'
import { SegmentedFileChunkStorage } from '../../src/background/chunk-storage.js'

const enc = new TextEncoder()
const dec = new TextDecoder()

describe('SimpleStorage integration (fake-indexeddb)', () => {
	beforeEach(() => {
		webextEnv.resetIndexedDB()
	})

	it('runs schema migrations across versions and preserves existing data', async () => {
		let ranV1 = false
		const s1 = await SimpleStorage.create('test-migrate-db', {
			version: 1,
			objectStoreName: 'items',
			migrate: async () => {
				ranV1 = true
			},
		})
		assert.equal(ranV1, true)
		await s1.set('k1', { v: 1 })
		s1.close()

		let ranV2 = false
		const s2 = await SimpleStorage.create('test-migrate-db', {
			version: 2,
			objectStoreName: 'items',
			migrate: async () => {
				ranV2 = true
			},
		})
		assert.equal(ranV2, true)
		assert.deepEqual(await s2.get('k1'), { v: 1 })
		await s2.set('k2', { v: 20 })
		assert.deepEqual(await s2.get('k2'), { v: 20 })
		s2.close()
	})

	it('supports set/get/insert/keys/getAll/entries/delete/clear and transaction read-only enforcement', async () => {
		const storage = await SimpleStorage.create('test-ops-db')
		try {
			await storage.set('a', 1)
			await storage.set('b', 2)
			await storage.set('c', 3)

			assert.deepEqual(await storage.keys(), ['a', 'b', 'c'])
			assert.deepEqual(await storage.getAll(IDBKeyRange.bound('a', 'b')), [1, 2])

			// insert returns existing without calling fn, or creates when missing
			let fnCalled = false
			assert.equal(await storage.insert('a', () => { fnCalled = true; return 99 }), 1)
			assert.equal(fnCalled, false)
			assert.equal(await storage.insert('d', () => { fnCalled = true; return 4 }), 4)
			assert.equal(fnCalled, true)

			// entries cursor iteration
			const collected: [IDBValidKey, unknown][] = []
			for await (const cursor of storage.entries(IDBKeyRange.bound('b', 'd'), 'readonly')) {
				collected.push([cursor.key, cursor.value])
			}
			assert.deepEqual(collected, [['b', 2], ['c', 3], ['d', 4]])

			// Nested readwrite inside readonly transaction throws ReadOnlyError
			await assert.rejects(
				storage.transaction('readonly', () => storage.transaction('readwrite', async () => 1)),
				(e: any) => e?.name === 'ReadOnlyError'
			)

			// Nested readwrite inside readwrite succeeds
			const sum = await storage.transaction('readwrite', async () => {
				await storage.set('e', 5)
				return (await storage.get<number>('a')) + (await storage.get<number>('e'))
			})
			assert.equal(sum, 6)

			await storage.delete('b')
			assert.equal(await storage.get('b'), undefined)
			await storage.clear()
			assert.deepEqual(await storage.keys(), [])
		} finally {
			storage.close()
		}
	})
})

describe('SegmentedFileChunkStorage integration (fake-indexeddb)', () => {
	it('writes, flushes, loads across gaps, assembles File, reads slices, and resets safely', async () => {
		const storage = new SegmentedFileChunkStorage(101)
		await storage.init(false)

		const w0 = storage.writer(0)
		const w1 = storage.writer(10)

		await w0.write(new Uint8Array(0)) // empty write ignored
		await w0.write(enc.encode('Hello'))
		await w0.write(enc.encode(', '))
		await w1.write(enc.encode('World!'))
		await w0.flush()
		await w1.flush()

		assert.equal(w0.writtenSize, 7)
		assert.equal(w1.writtenSize, 6)

		// Reload in a fresh SegmentedFileChunkStorage instance with a gap [7..10)
		const reloaded = new SegmentedFileChunkStorage(101)
		await reloaded.init(true)
		const writers = await reloaded.load()
		assert.equal(writers.length, 2)
		assert.equal(writers[0].startPosition, 0)
		assert.equal(writers[0].writtenSize, 7)
		assert.equal(writers[1].startPosition, 10)
		assert.equal(writers[1].writtenSize, 6)

		// Fill the gap [7..10) using writer[0]
		await writers[0].write(enc.encode('---'))
		await writers[0].flush()

		const file = await reloaded.getFile()
		assert.equal(dec.decode(await file.arrayBuffer()), 'Hello, ---World!')

		const slices: Uint8Array[] = []
		for await (const buf of reloaded.readSlices()) {
			slices.push(new Uint8Array(buf))
		}
		assert.equal(slices.map(s => dec.decode(s)).join(''), 'Hello, ---World!')

		// Old flushSentry writer becomes a no-op after reset()
		const staleWriter = reloaded.writer(16)
		await staleWriter.write(enc.encode('STALE'))
		await reloaded.reset()
		await staleWriter.flush()

		const emptyFile = await reloaded.getFile()
		assert.equal(emptyFile.size, 0)
		await reloaded.delete()
	})

	it('dispatches onError when flush fails and keeps subsequent operations functional', async () => {
		const storage = new SegmentedFileChunkStorage(102)
		await storage.init(false)

		const errors: Error[] = []
		storage.onError.listen(err => { errors.push(err) })

		const writer = storage.writer(0)
		// Force storage.set to reject once
		const origSet = storage.storage.set.bind(storage.storage)
		storage.storage.set = async () => { throw new Error('disk full') }
		await writer.write(enc.encode('abc'))
		await assert.rejects(writer.flush(), { message: 'disk full' })
		assert.equal(errors.length, 1)
		assert.equal(errors[0].message, 'disk full')

		storage.storage.set = origSet
		await writer.write(enc.encode('def'))
		await writer.flush()
		const file = await storage.getFile()
		assert.equal(dec.decode(await file.arrayBuffer()), 'abcdef')
		await storage.delete()
	})
})
