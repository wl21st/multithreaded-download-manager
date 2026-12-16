import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { webextEnv } from '../helpers/webext-env.js'
import { RangeServer, makeTestPayload } from '../helpers/range-server.js'
import { TaskData, MultithreadedTaskData } from '../../src/common/task-data.js'
import { nativeHostClient, MAX_WRITE_CHUNK_BYTES } from '../../src/background/native-host-client.js'
import { Connection } from '../../src/background/connection.js'

const nodeProcess = (globalThis as any).process

webextEnv.enableWebRequestFetchBridge(true)

async function waitUntil(predicate: () => boolean, timeoutMs = 30000) {
	const deadline = Date.now() + timeoutMs
	while (!predicate()) {
		if (Date.now() > deadline) {
			throw new Error('Timed out waiting for benchmark condition')
		}
		await new Promise(r => setTimeout(r, 10))
	}
}

async function main() {
	const server = new RangeServer()
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdm-pipeline-bench-'))

	await server.start()
	await import('../../src/background/background.js')
	const { Task, taskSyncRemote } = await import('../../src/background/task.js')
	await Task.initialization

	webextEnv.enableRealNativeHostBridge(true)
	await webextEnv.setStorage({
		destinationMode: 'explicitFolder',
		destinationPath: tmpDir,
		destinationSubfolder: '',
	})

	// Instrument Task.prototype.syncProgress
	let progressCalls = 0
	const origSyncProgress = (Task.prototype as any).syncProgress
	;(Task.prototype as any).syncProgress = function (value: any) {
		progressCalls++
		return origSyncProgress.call(this, value)
	}

	// Instrument nativeHostClient.writeChunk
	let writeChunkCalls = 0
	let writeChunkTotalBytes = 0
	let writeChunkLargeFrames = 0
	const origWriteChunk = nativeHostClient.writeChunk.bind(nativeHostClient)
	nativeHostClient.writeChunk = (async (params: any) => {
		writeChunkCalls++
		const len = params.data.byteLength
		writeChunkTotalBytes += len
		if (len >= MAX_WRITE_CHUNK_BYTES * 0.8) {
			writeChunkLargeFrames++
		}
		return origWriteChunk(params)
	}) as typeof nativeHostClient.writeChunk

	// Instrument Connection.prototype.setPaused
	let pauseToggles = 0
	const origSetPaused = Connection.prototype.setPaused
	Connection.prototype.setPaused = function (this: Connection, paused: boolean) {
		const before = this.isPaused
		origSetPaused.call(this, paused)
		if (this.isPaused !== before) {
			pauseToggles++
		}
	}

	try {
		const TASK_COUNT = 3
		const PAYLOAD_BYTES = 8 * 1024 * 1024 // 8 MiB per task = 24 MiB total
		const payload = makeTestPayload(PAYLOAD_BYTES)
		server.setRoute('/bench.bin', {
			data: payload,
			acceptRanges: true,
			chunkSize: 32 * 1024, // simulate 32 KiB network chunks
			chunkDelayMs: 1,
		})

		progressCalls = 0
		writeChunkCalls = 0
		writeChunkTotalBytes = 0
		writeChunkLargeFrames = 0
		pauseToggles = 0

		const cpuBefore = nodeProcess.cpuUsage()
		const startNs = nodeProcess.hrtime.bigint()

		const tasks = await Promise.all(
			Array.from({ length: TASK_COUNT }, (_, idx) =>
				Task.create({
					...TaskData.default(),
					url: server.url('/bench.bin'),
					filenameTemplate: `bench-${idx}.bin`,
					maxThreads: 4,
					minChunkSize: 64,
					maxRetries: 2,
				} as MultithreadedTaskData)
			)
		)

		await waitUntil(() => tasks.every(t => t.data.state === 'completed'))

		const elapsedMs = Number(nodeProcess.hrtime.bigint() - startNs) / 1e6
		const cpuDelta = nodeProcess.cpuUsage(cpuBefore)
		const jsCpuMs = (cpuDelta.user + cpuDelta.system) / 1000
		const totalMb = (TASK_COUNT * PAYLOAD_BYTES) / (1024 * 1024)
		const avgFrameBytes = writeChunkCalls ? writeChunkTotalBytes / writeChunkCalls : 0
		const largeFramePct = writeChunkCalls ? (writeChunkLargeFrames / writeChunkCalls) * 100 : 0
		const progressPerSecPerTask = elapsedMs > 0 ? progressCalls / (elapsedMs / 1000) / TASK_COUNT : 0

		console.log(`=== Extension Transfer Pipeline Benchmark (MAX_WRITE_CHUNK_BYTES=${MAX_WRITE_CHUNK_BYTES}) ===`)
		console.log(`  Tasks: ${TASK_COUNT} x ${PAYLOAD_BYTES / (1024 * 1024)} MiB (${totalMb.toFixed(1)} MiB total, 32 KiB net chunks)`)
		console.log(`  Elapsed: ${elapsedMs.toFixed(1)} ms | Throughput: ${(totalMb / (elapsedMs / 1000)).toFixed(2)} MB/s`)
		console.log(`  Extension+Host JS CPU (in-process): ${jsCpuMs.toFixed(1)} ms (${((jsCpuMs / elapsedMs) * 100).toFixed(1)}%)`)
		console.log(`  progress() calls: ${progressCalls} (${progressPerSecPerTask.toFixed(1)}/sec per task)`)
		console.log(`  writeChunk() calls: ${writeChunkCalls} | Avg size: ${avgFrameBytes.toFixed(0)} B | >=80% target: ${largeFramePct.toFixed(1)}%`)
		console.log(`  Backpressure pause/resume toggles: ${pauseToggles}`)

		for (const t of tasks) {
			t.remove()
		}
		await new Promise(r => setTimeout(r, 50))
	} finally {
		nativeHostClient.disconnect()
		webextEnv.enableRealNativeHostBridge(false)
		await webextEnv.closeRealNativeHosts()
		webextEnv.enableWebRequestFetchBridge(false)
		await server.close()
		fs.rmSync(tmpDir, { recursive: true, force: true })
	}
}

main().catch((err) => {
	console.error(err)
	nodeProcess.exit(1)
})
