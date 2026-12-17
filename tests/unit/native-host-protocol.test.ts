import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = fs.existsSync(path.resolve(__dirname, '../../native-host/host.mjs'))
	? path.resolve(__dirname, '../..')
	: path.resolve(__dirname, '../../..')

async function loadProtocol() {
	return await import(pathToFileURL(path.join(REPO_ROOT, 'native-host/lib/protocol.mjs')).href)
}
async function loadHost() {
	return await import(pathToFileURL(path.join(REPO_ROOT, 'native-host/host.mjs')).href)
}

describe('native-host protocol & framing', () => {
	it('encodes and decodes UTF-8 byte-length frames including multi-byte CJK/emoji split mid-character', async () => {
		const { FrameDecoder, encodeFrame, PROTOCOL_VERSION } = await loadProtocol()
		const payload = {
			protocolVersion: PROTOCOL_VERSION,
			reqId: 'req-utf8',
			command: 'validateDestination',
			params: {
				destinationMode: 'explicitFolder',
				destinationPath: '/tmp/测试目录/日本語_한글/📦🚀',
				destinationSubfolder: 'sub/フォルダ',
			},
		}
		const frame = encodeFrame(payload)
		const expectedByteLen = Buffer.byteLength(JSON.stringify(payload), 'utf8')
		assert.equal(frame.readUInt32LE(0), expectedByteLen)
		assert.ok(expectedByteLen > JSON.stringify(payload).length)

		const decoder = new FrameDecoder()
		const decoded: any[] = []
		// Feed 1 byte at a time so multi-byte UTF-8 sequences are split across every boundary
		for (let i = 0; i < frame.length; i++) {
			decoded.push(...decoder.push(frame.subarray(i, i + 1)))
		}
		assert.equal(decoded.length, 1)
		assert.deepEqual(decoded[0], payload)
	})

	it('assembles many fragments and keeps the trailing partial frame for the next push', async () => {
		const { FrameDecoder, encodeFrame } = await loadProtocol()
		const decoder = new FrameDecoder()
		const payload = { data: 'x'.repeat(256 * 1024) }
		const frame = encodeFrame(payload)
		const next = encodeFrame({ reqId: 'next' })
		const last = encodeFrame({ reqId: 'last' })
		const tailOffset = frame.length - 10
		for (let i = 0; i < tailOffset; i += 4) {
			assert.deepEqual(decoder.push(frame.subarray(i, Math.min(i + 4, tailOffset))), [])
		}
		assert.deepEqual(decoder.push(Buffer.concat([
			frame.subarray(tailOffset), next, last.subarray(0, 3),
		])), [payload, { reqId: 'next' }])
		assert.deepEqual(decoder.push(last.subarray(3)), [{ reqId: 'last' }])
	})

	it('rejects oversized frames, protocol mismatches, unsupported commands, oversized chunks, and lone surrogates/NUL', async () => {
		const {
			FrameDecoder,
			validateRequest,
			encodeFrame,
			mapOsError,
			ERROR_CODES,
			MAX_WRITE_CHUNK_BYTES,
			PROTOCOL_VERSION,
		} = await loadProtocol()

		const decoder = new FrameDecoder(1024)
		const oversizedHeader = Buffer.alloc(4)
		oversizedHeader.writeUInt32LE(2048, 0)
		assert.throws(() => decoder.push(oversizedHeader), (e: any) => e.code === ERROR_CODES.INVALID_REQUEST)

		assert.throws(
			() => validateRequest({ protocolVersion: 99, reqId: '1', command: 'ping' }),
			(e: any) => e.code === ERROR_CODES.PROTOCOL_MISMATCH
		)
		assert.throws(
			() => validateRequest({ protocolVersion: PROTOCOL_VERSION, reqId: '1', command: 'shellExec' }),
			(e: any) => e.code === ERROR_CODES.INVALID_REQUEST
		)

		// Command allowlist includes pickFolder
		const pickReq = validateRequest({
			protocolVersion: PROTOCOL_VERSION,
			reqId: 'pick-1',
			command: 'pickFolder',
			params: { initialPath: '/tmp' },
		})
		assert.equal(pickReq.command, 'pickFolder')

		// Reject chunk > 256 KiB
		const tooBigBase64 = Buffer.alloc(MAX_WRITE_CHUNK_BYTES + 1, 0x41).toString('base64')
		assert.throws(
			() =>
				validateRequest({
					protocolVersion: PROTOCOL_VERSION,
					reqId: 'w-1',
					command: 'writeChunk',
					params: { taskUuid: 'task-1', offset: 0, dataBase64: tooBigBase64 },
				}),
			(e: any) => e.code === ERROR_CODES.INVALID_REQUEST
		)

		// Reject NUL and lone surrogates
		assert.throws(
			() =>
				validateRequest({
					protocolVersion: PROTOCOL_VERSION,
					reqId: 'n-1',
					command: 'validateDestination',
					params: { destinationMode: 'explicitFolder', destinationPath: '/tmp/bad\u0000path' },
				}),
			(e: any) => e.code === ERROR_CODES.FILENAME_INVALID
		)
		assert.throws(
			() =>
				validateRequest({
					protocolVersion: PROTOCOL_VERSION,
					reqId: 's-1',
					command: 'validateDestination',
					params: { destinationMode: 'explicitFolder', destinationPath: '/tmp/lone-\uD800-surrogate' },
				}),
			(e: any) => e.code === ERROR_CODES.FILENAME_INVALID
		)

		assert.equal(mapOsError(Object.assign(new Error('full'), { code: 'ENOSPC' })).code, ERROR_CODES.DISK_FULL)
		assert.equal(mapOsError(Object.assign(new Error('denied'), { code: 'EROFS' })).code, ERROR_CODES.PERMISSION_DENIED)
		assert.equal(mapOsError(Object.assign(new Error('xdev'), { code: 'EXDEV' })).code, ERROR_CODES.CROSS_DEVICE_FINALIZE)
		assert.ok(encodeFrame({ ok: true }).length > 4)
	})

	it('handles host session ping and typed error responses over stream framing', async () => {
		const { FrameDecoder, encodeFrame, ERROR_CODES, PROTOCOL_VERSION } = await loadProtocol()
		const { startHostSession } = await loadHost()

		const input = new PassThrough()
		const output = new PassThrough()
		const decoder = new FrameDecoder()
		const responses: any[] = []
		output.on('data', (chunk: Uint8Array) => {
			responses.push(...decoder.push(chunk))
		})

		const session = startHostSession({ input: input as any, output: output as any })
		input.write(encodeFrame({ protocolVersion: PROTOCOL_VERSION, reqId: 'p1', command: 'ping', params: {} }))
		input.write(encodeFrame({ protocolVersion: 2, reqId: 'p2', command: 'ping', params: {} }))
		input.end()
		await session.done

		assert.equal(responses.length, 2)
		const pingRes = responses.find(r => r.reqId === 'p1')
		assert.equal(pingRes.ok, true)
		assert.equal(pingRes.result.protocolVersion, PROTOCOL_VERSION)

		const errRes = responses.find(r => r.reqId === 'p2')
		assert.equal(errRes.ok, false)
		assert.equal(errRes.error.code, ERROR_CODES.PROTOCOL_MISMATCH)
		assert.ok(os.tmpdir())
	})
})
