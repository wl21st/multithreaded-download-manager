#!/usr/bin/env node
import { pathToFileURL } from 'node:url'
import { createHostOperations } from './lib/fs-ops.mjs'
import {
	FrameDecoder,
	encodeFrame,
	formatErrorResponse,
	formatSuccessResponse,
	validateRequest,
} from './lib/protocol.mjs'

export function startHostSession({
	input = process.stdin,
	output = process.stdout,
	deps = {},
} = {}) {
	const ops = createHostOperations(deps)
	const decoder = new FrameDecoder()
	let writeChain = Promise.resolve()
	let closed = false

	function sendResponse(payload) {
		if (closed) return Promise.resolve()
		const frame = encodeFrame(payload)
		const p = writeChain.then(() => new Promise(resolve => {
			if (closed) return resolve()
			output.write(frame, () => resolve())
		}))
		writeChain = p.catch(() => {})
		return p
	}

	const pendingRequests = new Set()

	function handleRawMessage(raw) {
		const reqId = raw && typeof raw === 'object' ? raw.reqId ?? null : null
		const task = (async () => {
			try {
				const validated = validateRequest(raw)
				const result = await ops.dispatch(validated)
				await sendResponse(formatSuccessResponse(validated.reqId, result))
			} catch (err) {
				await sendResponse(formatErrorResponse(reqId, err))
			}
		})()
		pendingRequests.add(task)
		task.finally(() => pendingRequests.delete(task))
	}

	function onData(chunk) {
		try {
			const messages = decoder.push(chunk)
			for (const msg of messages) {
				handleRawMessage(msg)
			}
		} catch (err) {
			void sendResponse(formatErrorResponse(null, err))
		}
	}

	async function shutdown() {
		if (closed) return
		await Promise.allSettled([...pendingRequests])
		await writeChain
		closed = true
		await ops.closeAll()
	}

	input.on('data', onData)
	const donePromise = new Promise(resolve => {
		const finish = () => {
			void shutdown().then(resolve)
		}
		input.once('end', finish)
		input.once('close', finish)
		input.once('error', finish)
	})

	return {
		done: donePromise,
		shutdown,
		ops,
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const session = startHostSession()
	const onSignal = () => {
		void session.shutdown().then(() => process.exit(0))
	}
	process.once('SIGINT', onSignal)
	process.once('SIGTERM', onSignal)
	void session.done.then(() => process.exit(0))
}
