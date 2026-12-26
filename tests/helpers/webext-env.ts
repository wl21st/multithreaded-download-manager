import { randomFillSync } from 'node:crypto'
import { spawn, ChildProcess } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { IDBKeyRange } from 'fake-indexeddb'
import FDBFactory from 'fake-indexeddb/lib/FDBFactory'

const require = createRequire(import.meta.url)
const CSON = require('cson')

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// Works both from tests/helpers/ and .test-dist/tests/helpers/
const REPO_ROOT = fs.existsSync(path.resolve(__dirname, '../../src/_locales/en/messages.cson'))
	? path.resolve(__dirname, '../..')
	: path.resolve(__dirname, '../../..')

type Listener = (...args: any[]) => any

export class MockWebExtEvent<T extends Listener = Listener> {
	private listeners = new Set<T>()

	addListener = (fn: T) => {
		this.listeners.add(fn)
	}
	removeListener = (fn: T) => {
		this.listeners.delete(fn)
	}
	hasListener = (fn: T) => {
		return this.listeners.has(fn)
	}
	clear() {
		this.listeners.clear()
	}
	dispatch(...args: Parameters<T>): ReturnType<T>[] {
		const results: ReturnType<T>[] = []
		for (const fn of [...this.listeners]) {
			results.push(fn(...args))
		}
		return results
	}
	get size() {
		return this.listeners.size
	}
}

function loadMessages(): Record<string, { message: string }> {
	const file = path.join(REPO_ROOT, 'src/_locales/en/messages.cson')
	return CSON.parseCSONFile(file)
}

const messages = loadMessages()
const storageData: Record<string, any> = {}
let platformOS: browser.runtime.PlatformOs = 'win'
let nextDownloadId = 1
let nextMenuId = 1
let nextWindowId = 1

type DownloadOptions = Parameters<typeof browser.downloads.download>[0]
type DownloadQuery = Parameters<typeof browser.downloads.erase>[0]

export interface MockNativePort {
	name: string
	error?: { message: string }
	onMessage: MockWebExtEvent<(msg: any) => void>
	onDisconnect: MockWebExtEvent<(port: MockNativePort) => void>
	postMessage(msg: any): void
	disconnect(): void
}

let connectNativeHandler: ((application: string) => MockNativePort) | undefined
let realNativeHostEnabled = false
const activeRealHostChildren = new Set<ChildProcess>()

export function createRealNativeHostPort(application: string): MockNativePort {
	const onMessage = new MockWebExtEvent<(msg: any) => void>()
	const onDisconnect = new MockWebExtEvent<(port: MockNativePort) => void>()
	const hostScript = path.join(REPO_ROOT, 'native-host/host.mjs')
	const child = spawn(process.execPath, [hostScript], {
		stdio: ['pipe', 'pipe', 'pipe'],
	})
	activeRealHostChildren.add(child)

	let rxBuf = Buffer.alloc(0)
	let disconnected = false
	const port: MockNativePort = {
		name: application,
		onMessage,
		onDisconnect,
		postMessage(msg: any) {
			if (disconnected) {
				throw new Error('Attempt to postMessage on disconnected port')
			}
			const json = JSON.stringify(msg)
			const len = Buffer.byteLength(json, 'utf8')
			const frame = Buffer.allocUnsafe(4 + len)
			frame.writeUInt32LE(len, 0)
			frame.write(json, 4, len, 'utf8')
			child.stdin.write(frame)
		},
		disconnect() {
			if (disconnected) return
			disconnected = true
			try { child.stdin.end() } catch { }
		},
	}

	child.stdout.on('data', (chunk: Uint8Array) => {
		const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
		rxBuf = rxBuf.length ? Buffer.concat([rxBuf, buf]) : buf
		while (rxBuf.length >= 4) {
			const msgLen = rxBuf.readUInt32LE(0)
			if (rxBuf.length < 4 + msgLen) break
			const payload = rxBuf.subarray(4, 4 + msgLen).toString('utf8')
			rxBuf = rxBuf.subarray(4 + msgLen)
			try {
				onMessage.dispatch(JSON.parse(payload))
			} catch { }
		}
	})

	child.once('close', code => {
		activeRealHostChildren.delete(child)
		if (!disconnected) {
			disconnected = true
			if (code && code !== 0) {
				port.error = { message: `Native host exited with code ${code}` }
			}
			onDisconnect.dispatch(port)
		}
	})

	return port
}

function createUnavailableNativePort(application: string): MockNativePort {
	const onMessage = new MockWebExtEvent<(msg: any) => void>()
	const onDisconnect = new MockWebExtEvent<(port: MockNativePort) => void>()
	let disconnected = false
	const port: MockNativePort = {
		name: application,
		error: { message: `No such native application ${application}` },
		onMessage,
		onDisconnect,
		postMessage() {
			if (disconnected) throw new Error('Attempt to postMessage on disconnected port')
		},
		disconnect() {
			disconnected = true
		},
	}
	queueMicrotask(() => {
		if (!disconnected) {
			disconnected = true
			onDisconnect.dispatch(port)
		}
	})
	return port
}

let downloadHandler: ((options: DownloadOptions) => Promise<number> | number) | undefined

export const recorded = {
	downloadCalls: [] as DownloadOptions[],
	cancelCalls: [] as number[],
	eraseCalls: [] as DownloadQuery[],
	tabsCreateCalls: [] as any[],
	tabsRemoveCalls: [] as number[],
	windowsCreateCalls: [] as any[],
	notificationsCreateCalls: [] as any[],
	badgeTextCalls: [] as any[],
	menusCreateCalls: [] as any[],
	menusUpdateCalls: [] as { id: string | number; updateProperties: any }[],
	menusRemoveCalls: [] as (string | number)[],
	menusRefreshCalls: 0,
	windowsRemoveCalls: [] as number[],
}

const storageOnChanged = new MockWebExtEvent<(changes: Record<string, { oldValue?: any; newValue?: any }>, areaName: string) => void>()
const runtimeOnMessage = new MockWebExtEvent<(message: any, sender?: any, sendResponse?: any) => any>()
const runtimeOnConnect = new MockWebExtEvent<(port: any) => void>()
const runtimeOnInstalled = new MockWebExtEvent<(details: any) => void>()
const runtimeOnUpdateAvailable = new MockWebExtEvent<(details?: any) => void>()

const downloadsOnChanged = new MockWebExtEvent<(delta: any) => void>()
const downloadsOnErased = new MockWebExtEvent<(id: number) => void>()
const downloadsOnCreated = new MockWebExtEvent<(item: any) => void>()

const webRequestOnHeadersReceived = new MockWebExtEvent<(details: any) => any>()
const webRequestOnBeforeRedirect = new MockWebExtEvent<(details: any) => void>()
const webRequestOnBeforeSendHeaders = new MockWebExtEvent<(details: any) => any>()
const webRequestOnCompleted = new MockWebExtEvent<(details: any) => void>()
const webRequestOnErrorOccurred = new MockWebExtEvent<(details: any) => void>()

const windowsOnRemoved = new MockWebExtEvent<(id: number) => void>()
const windowsOnFocusChanged = new MockWebExtEvent<(id: number) => void>()
const browserActionOnClicked = new MockWebExtEvent<() => void>()
const themeOnUpdated = new MockWebExtEvent<() => void>()
const menusOnShown = new MockWebExtEvent<(info: any, tab?: any) => void>()
const menusOnClicked = new MockWebExtEvent<(info: any, tab?: any) => void>()

function cloneValue<T>(v: T): T {
	if (v === undefined || v === null || typeof v !== 'object') return v
	return JSON.parse(JSON.stringify(v))
}

const EXTENSION_ORIGIN = 'moz-extension://test-extension-id'

const mockBrowser = {
	runtime: {
		getManifest: () => ({
			manifest_version: 2,
			name: 'Multithreaded Download Manager',
			version: '3.6.0',
			background: { page: `${EXTENSION_ORIGIN}/background/background.html` },
			browser_action: { default_popup: `${EXTENSION_ORIGIN}/panel/panel.html` },
			options_ui: { page: `${EXTENSION_ORIGIN}/options/options.html` },
		}),
		getURL: (p: string) => new URL(p, `${EXTENSION_ORIGIN}/`).href,
		getPlatformInfo: async () => ({ os: platformOS, arch: 'x86-64', nacl_arch: 'x86-64' }),
		reload: () => { },
		openOptionsPage: async () => { },
		onMessage: runtimeOnMessage,
		sendMessage: async (message: any) => {
			const results = runtimeOnMessage.dispatch(message, {}, () => { })
			for (const res of results) {
				if (res !== undefined) return await res
			}
			throw new Error('Could not establish connection. Receiving end does not exist.')
		},
		onConnect: runtimeOnConnect,
		connectNative: (application: string) => {
			if (connectNativeHandler) return connectNativeHandler(application)
			if (realNativeHostEnabled) return createRealNativeHostPort(application)
			return createUnavailableNativePort(application)
		},
		onInstalled: runtimeOnInstalled,
		onUpdateAvailable: runtimeOnUpdateAvailable,
	},
	storage: {
		local: {
			get: async (keys?: string | string[] | Record<string, any> | null) => {
				if (keys === undefined || keys === null) {
					const out: Record<string, any> = {}
					for (const k of Object.keys(storageData)) out[k] = cloneValue(storageData[k])
					return out
				}
				if (typeof keys === 'string') {
					return keys in storageData ? { [keys]: cloneValue(storageData[keys]) } : {}
				}
				if (Array.isArray(keys)) {
					const out: Record<string, any> = {}
					for (const k of keys) {
						if (k in storageData) out[k] = cloneValue(storageData[k])
					}
					return out
				}
				const out: Record<string, any> = {}
				for (const [k, defVal] of Object.entries(keys)) {
					out[k] = k in storageData ? cloneValue(storageData[k]) : defVal
				}
				return out
			},
			set: async (items: Record<string, any>) => {
				const changes: Record<string, { oldValue?: any; newValue?: any }> = {}
				for (const [k, newValue] of Object.entries(items)) {
					const oldValue = k in storageData ? cloneValue(storageData[k]) : undefined
					storageData[k] = cloneValue(newValue)
					changes[k] = { oldValue, newValue: cloneValue(newValue) }
				}
				storageOnChanged.dispatch(changes, 'local')
			},
			remove: async (keys: string | string[]) => {
				const list = Array.isArray(keys) ? keys : [keys]
				const changes: Record<string, { oldValue?: any; newValue?: any }> = {}
				for (const k of list) {
					if (k in storageData) {
						changes[k] = { oldValue: cloneValue(storageData[k]), newValue: undefined }
						delete storageData[k]
					}
				}
				if (Object.keys(changes).length) storageOnChanged.dispatch(changes, 'local')
			},
			clear: async () => {
				const keys = Object.keys(storageData)
				if (!keys.length) return
				const changes: Record<string, { oldValue?: any; newValue?: any }> = {}
				for (const k of keys) {
					changes[k] = { oldValue: cloneValue(storageData[k]), newValue: undefined }
					delete storageData[k]
				}
				storageOnChanged.dispatch(changes, 'local')
			},
		},
		onChanged: storageOnChanged,
	},
	i18n: {
		getMessage: (key: string, substitutions?: string | number | (string | number)[]) => {
			const entry = messages[key]
			if (!entry) return ''
			let msg = entry.message
			if (substitutions !== undefined) {
				const subs = Array.isArray(substitutions) ? substitutions : [substitutions]
				msg = msg.replace(/\$([1-9]|\$)/g, (_, d: string) =>
					d === '$' ? '$' : String(subs[Number(d) - 1] ?? '')
				)
			}
			return msg
		},
	},
	downloads: {
		onChanged: downloadsOnChanged,
		onErased: downloadsOnErased,
		onCreated: downloadsOnCreated,
		search: async (_query?: any) => [],
		download: async (options: DownloadOptions) => {
			recorded.downloadCalls.push(options)
			if (downloadHandler) return await downloadHandler(options)
			const id = nextDownloadId++
			setTimeout(() => {
				downloadsOnChanged.dispatch({ id, state: { current: 'complete' } })
			}, 0)
			return id
		},
		cancel: async (id: number) => {
			recorded.cancelCalls.push(id)
		},
		erase: async (query: browser.downloads.DownloadQuery) => {
			recorded.eraseCalls.push(query)
			return []
		},
	},
	webRequest: {
		onHeadersReceived: webRequestOnHeadersReceived,
		onBeforeRedirect: webRequestOnBeforeRedirect,
		onBeforeSendHeaders: webRequestOnBeforeSendHeaders,
		onCompleted: webRequestOnCompleted,
		onErrorOccurred: webRequestOnErrorOccurred,
		filterResponseData: () => ({
			ondata: null,
			onstop: null,
			onerror: null,
			close() { },
			write() { },
			disconnect() { },
		}),
	},
	menus: {
		onShown: menusOnShown,
		onClicked: menusOnClicked,
		create: (props: any) => {
			recorded.menusCreateCalls.push(props)
			return props.id ?? `menu-${nextMenuId++}`
		},
		update: async (id: string | number, updateProperties: any) => {
			recorded.menusUpdateCalls.push({ id, updateProperties })
		},
		remove: async (id: string | number) => {
			recorded.menusRemoveCalls.push(id)
		},
		refresh: async () => {
			recorded.menusRefreshCalls++
		},
	},
	browserAction: {
		onClicked: browserActionOnClicked,
		setPopup: async () => { },
		setTitle: async () => { },
		setBadgeText: async (details: any) => { recorded.badgeTextCalls.push(details) },
		setBadgeTextColor: async () => { },
		setBadgeBackgroundColor: async () => { },
		setIcon: async () => { },
	},
	notifications: {
		create: async (options: any) => {
			recorded.notificationsCreateCalls.push(options)
			return 'notif-1'
		},
	},
	tabs: {
		create: async (props: any) => {
			recorded.tabsCreateCalls.push(props)
			return { id: 1, url: props.url }
		},
		get: async (tabId: number) => ({ id: tabId, url: 'about:blank', windowId: 1 }),
		getCurrent: async () => ({ id: 1, url: 'about:blank', windowId: 1 }),
		query: async (_queryInfo?: any): Promise<any[]> => [],
		update: async (_tabId: number, _updateProperties: any): Promise<any> => ({}),
		remove: async (tabId: number) => {
			recorded.tabsRemoveCalls.push(tabId)
		},
		executeScript: async (_tabId: number, _details?: any): Promise<any[]> => [],
	},
	windows: {
		WINDOW_ID_CURRENT: -2,
		onRemoved: windowsOnRemoved,
		onFocusChanged: windowsOnFocusChanged,
		create: async (props: any) => {
			recorded.windowsCreateCalls.push(props)
			return {
				id: nextWindowId++,
				width: props.width,
				height: props.height,
				left: props.left ?? 0,
				top: props.top ?? 0,
				tabs: [{ id: 1 }],
				focused: true,
			}
		},
		update: async () => ({}),
		get: async (id: number) => ({ id, type: 'popup', state: 'normal' }),
		getCurrent: async () => ({ id: 1, type: 'popup', state: 'normal' }),
		getLastFocused: async () => ({ id: 1, left: 0, top: 0, width: 1280, height: 800 }),
		remove: async (id: number) => {
			recorded.windowsRemoveCalls.push(id)
		},
	},
	sidebarAction: {
		open: async () => { },
	},
	theme: {
		getCurrent: async () => ({}),
		onUpdated: themeOnUpdated,
	},
}

const localStorageMap = new Map<string, string>()
let webRequestBridgeEnabled = false
let nextBridgeRequestId = 1

function installGlobals() {
	const g = globalThis as any
	g.window = g
	g.devicePixelRatio = 1
	g.location = new URL(`${EXTENSION_ORIGIN}/background/background.html`)
	g.browser = mockBrowser

	if (!g.crypto || typeof g.crypto.getRandomValues !== 'function') {
		g.crypto = {
			getRandomValues<T extends ArrayBufferView>(arr: T): T {
				return randomFillSync(arr)
			},
		}
	}

	if (!g.localStorage) {
		g.localStorage = {
			getItem: (k: string) => localStorageMap.get(k) ?? null,
			setItem: (k: string, v: string) => { localStorageMap.set(k, String(v)) },
			removeItem: (k: string) => { localStorageMap.delete(k) },
			clear: () => { localStorageMap.clear() },
		}
	}

	if (!g.document) {
		const fakeEl = {
			select() { },
			cloneNode() { return fakeEl },
			setAttribute() { },
			style: {},
			outerHTML: '<svg></svg>',
			getContext() {
				return {
					imageSmoothingEnabled: false,
					drawImage() { },
					getImageData() { return {} },
				}
			},
		}
		g.document = {
			characterSet: 'UTF-8',
			getElementById: () => fakeEl,
			addEventListener() { },
			removeEventListener() { },
			execCommand: () => true,
			createElement: () => fakeEl,
			querySelectorAll: () => [],
		}
	}

	if (!g.DOMParser) {
		g.DOMParser = class {
			parseFromString() {
				return {
					documentElement: {
						cloneNode() {
							return {
								style: {},
								setAttribute() { },
								outerHTML: '<svg></svg>',
							}
						},
					},
				}
			}
		}
	}

	if (!g.Image) {
		g.Image = class {
			width = 0
			height = 0
			private listeners = new Map<string, (() => void)[]>()
			addEventListener(type: string, fn: () => void) {
				const arr = this.listeners.get(type) || []
				arr.push(fn)
				this.listeners.set(type, arr)
			}
			set src(_v: string) {
				queueMicrotask(() => {
					for (const fn of this.listeners.get('load') || []) fn()
				})
			}
		}
	}

	if (!g.Audio) {
		g.Audio = class {
			volume = 1
			loop = false
			play() { return Promise.resolve() }
			pause() { }
		}
	}

	if (!g.indexedDB) {
		g.indexedDB = new FDBFactory()
	}
	if (!g.IDBKeyRange) {
		g.IDBKeyRange = IDBKeyRange
	}

	// Keep Node event loop clean when modules create idle MessageChannel instances (e.g. set-immediate.ts)
	if (typeof g.MessageChannel === 'function' && !g.MessageChannel.__webextWrapped) {
		const NativeMessageChannel = g.MessageChannel
		const WrappedMessageChannel = class extends NativeMessageChannel {
			constructor() {
				super()
				let pending = 0
				const p1: any = this.port1
				const p2: any = this.port2
				p1.unref?.()
				p2.unref?.()
				const proto = Object.getPrototypeOf(p1)
				const onmessageDesc = Object.getOwnPropertyDescriptor(proto, 'onmessage')
				if (onmessageDesc?.set) {
					Object.defineProperty(p1, 'onmessage', {
						configurable: true,
						get: () => onmessageDesc.get?.call(p1),
						set: fn => {
							onmessageDesc.set!.call(p1, fn)
							if (pending === 0) p1.unref?.()
						},
					})
				}
				const origPost = p2.postMessage.bind(p2)
				p2.postMessage = (...args: any[]) => {
					pending++
					p1.ref?.()
					return origPost(...args)
				}
				p1.addEventListener?.('message', () => {
					queueMicrotask(() => {
						pending = Math.max(0, pending - 1)
						if (pending === 0) p1.unref?.()
					})
				})
			}
		}
		;(WrappedMessageChannel as any).__webextWrapped = true
		g.MessageChannel = WrappedMessageChannel
	}

	// Intercept extension-relative URLs (e.g. /icons/icon-current-color.svg)
	const nativeFetch = g.fetch.bind(g)
	if (!nativeFetch.__webextWrapped) {
		const wrappedFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			if (typeof input === 'string' && input.startsWith('/')) {
				return new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
					status: 200,
					headers: { 'content-type': 'image/svg+xml' },
				})
			}
			if (webRequestBridgeEnabled && input instanceof Request) {
				const requestHeaders = [...input.headers.entries()].map(([name, value]) => ({ name, value }))
				if (requestHeaders.some(h => h.name.toLowerCase().startsWith('x-multithreaded-download-manager-'))) {
					const requestId = `bridge-req-${nextBridgeRequestId++}`
					webRequestOnBeforeSendHeaders.dispatch({ requestId, requestHeaders })
					let response: Response
					try {
						response = await nativeFetch(input, init)
					} catch (err: any) {
						queueMicrotask(() => {
							webRequestOnErrorOccurred.dispatch({
								requestId,
								error: err?.message || 'NetworkError',
							})
						})
						throw err
					}
					if (!response.body) {
						queueMicrotask(() => webRequestOnCompleted.dispatch({ requestId }))
						return response
					}
					const reader = response.body.getReader()
					let settled = false
					const settleCompleted = () => {
						if (settled) return
						settled = true
						queueMicrotask(() => webRequestOnCompleted.dispatch({ requestId }))
					}
					const settleError = (error: string) => {
						if (settled) return
						settled = true
						queueMicrotask(() => webRequestOnErrorOccurred.dispatch({ requestId, error }))
					}
					const stream = new ReadableStream<Uint8Array>({
						async pull(controller) {
							try {
								const { done, value } = await reader.read()
								if (done) {
									controller.close()
									settleCompleted()
									return
								}
								controller.enqueue(value)
							} catch (err: any) {
								controller.error(err)
								settleError(err?.message || 'NetworkError')
							}
						},
						async cancel(reason) {
							await reader.cancel(reason).catch(() => { })
							settleError('NS_BINDING_ABORTED')
						},
					})
					const wrapped = new Response(stream, {
						status: response.status,
						statusText: response.statusText,
						headers: response.headers,
					})
					Object.defineProperty(wrapped, 'url', { value: response.url })
					return wrapped
				}
			}
			return nativeFetch(input, init)
		}
		;(wrappedFetch as any).__webextWrapped = true
		g.fetch = wrappedFetch
	}
}

installGlobals()

export const webextEnv = {
	browser: mockBrowser,
	events: {
		storageOnChanged,
		runtimeOnMessage,
		runtimeOnConnect,
		downloadsOnChanged,
		downloadsOnErased,
		downloadsOnCreated,
		webRequestOnHeadersReceived,
		webRequestOnBeforeRedirect,
		webRequestOnBeforeSendHeaders,
		webRequestOnCompleted,
		webRequestOnErrorOccurred,
		menusOnShown,
		menusOnClicked,
	},
	setPlatformOS(os: browser.runtime.PlatformOs) {
		platformOS = os
	},
	setStorage(data: Record<string, any>) {
		return mockBrowser.storage.local.set(data)
	},
	clearStorage() {
		return mockBrowser.storage.local.clear()
	},
	getStorage() {
		return { ...storageData }
	},
	resetIndexedDB() {
		;(globalThis as any).indexedDB = new FDBFactory()
		;(globalThis as any).IDBKeyRange = IDBKeyRange
	},
	setDownloadHandler(fn?: (options: DownloadOptions) => Promise<number> | number) {
		downloadHandler = fn
	},
	enableWebRequestFetchBridge(enabled: boolean) {
		webRequestBridgeEnabled = enabled
	},
	setConnectNativeHandler(fn?: (application: string) => MockNativePort) {
		connectNativeHandler = fn
	},
	enableRealNativeHostBridge(enabled: boolean) {
		realNativeHostEnabled = enabled
	},
	async closeRealNativeHosts() {
		for (const child of [...activeRealHostChildren]) {
			try { child.stdin.end() } catch { }
			try { child.kill('SIGTERM') } catch { }
		}
		activeRealHostChildren.clear()
	},
	resetRecorded() {
		recorded.downloadCalls.length = 0
		recorded.cancelCalls.length = 0
		recorded.eraseCalls.length = 0
		recorded.tabsCreateCalls.length = 0
		recorded.tabsRemoveCalls.length = 0
		recorded.windowsCreateCalls.length = 0
		recorded.notificationsCreateCalls.length = 0
		recorded.badgeTextCalls.length = 0
		recorded.menusCreateCalls.length = 0
		recorded.menusUpdateCalls.length = 0
		recorded.menusRemoveCalls.length = 0
		recorded.menusRefreshCalls = 0
		recorded.windowsRemoveCalls.length = 0
	},
	getMessages() {
		return messages
	},
}
