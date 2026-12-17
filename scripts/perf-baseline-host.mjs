import { spawn, execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FrameDecoder, MAX_WRITE_CHUNK_BYTES, PROTOCOL_VERSION } from '../native-host/lib/protocol.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const HOST_PATH = path.resolve(__dirname, '..', 'native-host', 'host.mjs')

function encodeFrame(obj) {
	const json = JSON.stringify(obj)
	const payload = Buffer.from(json, 'utf8')
	const header = Buffer.allocUnsafe(4)
	header.writeUInt32LE(payload.length, 0)
	return Buffer.concat([header, payload])
}

function getChildCpuMs(pid) {
	try {
		const out = execFileSync('ps', ['-p', String(pid), '-o', 'time='], {
			encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
		}).trim()
		// Whole-second counters cannot measure these short scenarios reliably.
		const match = /^(?:(\d+):)?(\d+):(\d+\.\d+)$/.exec(out)
		if (!match) return undefined
		const [, hours = '0', minutes, seconds] = match
		return (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000
	} catch {
		return undefined
	}
}

async function runScenario({ name, chunkBytes, totalBytesPerTask, concurrency }) {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdm-host-bench-'))
	const child = spawn(process.execPath, [HOST_PATH], {
		stdio: ['pipe', 'pipe', 'pipe'],
	})

	const decoder = new FrameDecoder(16 * 1024 * 1024)
	const pending = new Map()
	let nextReqId = 1

	child.stdout.on('data', (chunk) => {
		for (const msg of decoder.push(chunk)) {
			const entry = pending.get(msg.reqId)
			if (entry) {
				pending.delete(msg.reqId)
				if (msg.ok) entry.resolve(msg.result)
				else entry.reject(new Error(`${msg.error?.code}: ${msg.error?.message}`))
			}
		}
	})

	let stderr = ''
	child.stderr.on('data', (d) => { stderr += d.toString() })

	function request(command, params = {}) {
		const reqId = `req-${nextReqId++}`
		return new Promise((resolve, reject) => {
			pending.set(reqId, { resolve, reject })
			const frame = encodeFrame({
				protocolVersion: PROTOCOL_VERSION,
				reqId,
				command,
				params,
			})
			if (!child.stdin.write(frame)) {
				// Backpressure handled naturally by Node stream buffer
			}
		})
	}

	try {
		await request('ping')

		// Pre-build a reusable base64 payload of chunkBytes
		const rawChunk = Buffer.alloc(chunkBytes, 0x5a)
		const dataBase64 = rawChunk.toString('base64')

		const taskUuids = []
		for (let t = 0; t < concurrency; t++) {
			const taskUuid = `bench-task-${t}-${Date.now()}`
			taskUuids.push(taskUuid)
			await request('openTask', {
				taskUuid,
				rootPath: tmpDir,
				isResume: false,
				expectedTotalSize: totalBytesPerTask,
			})
		}

		const cpuBeforeMs = getChildCpuMs(child.pid)
		const startNs = process.hrtime.bigint()

		let totalFrames = 0
		let totalBytes = 0
		const MAX_INFLIGHT_PER_TASK = 4

		await Promise.all(taskUuids.map(async (taskUuid) => {
			let offset = 0
			const inflight = new Set()
			while (offset < totalBytesPerTask) {
				const size = Math.min(chunkBytes, totalBytesPerTask - offset)
				const payloadB64 = size === chunkBytes
					? dataBase64
					: rawChunk.subarray(0, size).toString('base64')
				const p = request('writeChunk', {
					taskUuid,
					offset,
					dataBase64: payloadB64,
				}).finally(() => inflight.delete(p))
				inflight.add(p)
				totalFrames++
				totalBytes += size
				offset += size
				if (inflight.size >= MAX_INFLIGHT_PER_TASK) {
					await Promise.race(inflight)
				}
			}
			await Promise.all(inflight)
			await request('checkpoint', { taskUuid, totalSize: totalBytesPerTask })
		}))

		const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1e6
		const cpuAfterMs = getChildCpuMs(child.pid)

		for (let t = 0; t < taskUuids.length; t++) {
			await request('finalizeTask', {
				taskUuid: taskUuids[t],
				relativeTargetPath: `bench-${t}.bin`,
				expectedTotalSize: totalBytesPerTask,
			})
		}

		const mb = totalBytes / (1024 * 1024)
		const mbPerSec = mb / (elapsedMs / 1000)
		const framesPerSec = totalFrames / (elapsedMs / 1000)
		const avgBytesPerFrame = totalBytes / totalFrames

		console.log(`[${name}]`)
		console.log(`  Concurrency: ${concurrency} | Total: ${mb.toFixed(1)} MiB | Chunk: ${(chunkBytes / 1024).toFixed(0)} KiB`)
		console.log(`  Elapsed: ${elapsedMs.toFixed(1)} ms | Throughput: ${mbPerSec.toFixed(2)} MB/s`)
		console.log(`  Frames: ${totalFrames} (${framesPerSec.toFixed(1)} frames/s) | Avg bytes/frame: ${avgBytesPerFrame.toFixed(0)}`)
		if (cpuBeforeMs === undefined || cpuAfterMs === undefined || cpuAfterMs <= cpuBeforeMs || elapsedMs <= 0) {
			console.log('  Host CPU time: unavailable')
		} else {
			const cpuDeltaMs = cpuAfterMs - cpuBeforeMs
			const cpuPct = (cpuDeltaMs / elapsedMs) * 100
			console.log(`  Host CPU time: ${cpuDeltaMs.toFixed(0)} ms (${cpuPct.toFixed(1)}% of 1 core)`)
		}
	} finally {
		child.stdin.end()
		await new Promise((resolve) => child.once('exit', resolve))
		if (stderr.trim()) {
			console.error(`  [host stderr]: ${stderr.trim()}`)
		}
		fs.rmSync(tmpDir, { recursive: true, force: true })
	}
}

async function main() {
	console.log(`=== native-host Pipe & FS Baseline Benchmark (MAX_WRITE_CHUNK_BYTES=${MAX_WRITE_CHUNK_BYTES}) ===`)
	await runScenario({
		name: 'Small 32 KiB frames x 4 tasks (64 MiB)',
		chunkBytes: 32 * 1024,
		totalBytesPerTask: 16 * 1024 * 1024,
		concurrency: 4,
	})
	await runScenario({
		name: `Full ${(MAX_WRITE_CHUNK_BYTES / 1024).toFixed(0)} KiB frames x 4 tasks (128 MiB)`,
		chunkBytes: MAX_WRITE_CHUNK_BYTES,
		totalBytesPerTask: 32 * 1024 * 1024,
		concurrency: 4,
	})
}

main().catch((err) => {
	console.error(err)
	process.exit(1)
})
