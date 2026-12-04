# How does Multithreaded Download Manager work? {#repo-overview}

This Firefox Manifest V2 extension splits HTTP downloads across parallel `Range` connections, buffers chunks in IndexedDB, and saves the assembled file through `browser.downloads`.

- A persistent background page owns all task state, `webRequest` interception, parallel connections, and chunk storage.[](source:bg-remote)
- UI pages (`panel`, `create`, `edit`, `logs`, `options`) stay stateless and sync with the background page over a `browser.runtime.sendMessage` RPC proxy.[](source:rpc)
- Two pluggable transport backends (`StreamsConnection`, `StreamFilterConnection`) and two storage backends (`SegmentedFileChunkStorage`, `MutableFileChunkStorage`) handle Firefox API differences.[](source:conn)
- A custom `node build.js` script compiles TypeScript, Pug, Stylus, and CSON into an unpacked `dist/` folder or `.xpi` archive.[](source:build)

@answer scope="Firefox MV2 · v3.2b8 · c12ffb8"
@meta locale=en

@source manifest title="Extension manifest (MV2 permissions & entry points)" path=src/manifest.cson lines=1:47
@source build title="Build script (TS, Pug, Stylus, CSON pipeline)" path=build.js lines=16:36
@source bg-remote title="Background RPC handler" path=src/background/background.ts lines=15:70
@source bg-init title="Toolbar, menus, badge, and wake lock" path=src/background/init.ts lines=41:124
@source task-base title="Base Task registry and IndexedDB persistence" path=src/background/task.ts lines=19:142
@source mt-task title="MultithreadedTask core and 1s timer loop" path=src/background/multithreaded-task.ts lines=29:106
@source mt-split title="Thread gap filling and chunk bisection" path=src/background/multithreaded-task.ts lines=434:496
@source mt-save title="Checksum verification and Blob save" path=src/background/multithreaded-task.ts lines=498:544
@source conn title="Connection, Streams, and StreamFilter backends" path=src/background/connection.ts lines=32:180
@source storage title="ChunkStorage, MutableFile, and SegmentedFile" path=src/background/chunk-storage.ts lines=13:61
@source monitor title="Blocking webRequest download monitor" path=src/background/monitor.ts lines=47:181
@source panel title="Panel XTaskElement and TaskSyncRemote" path=src/panel/panel.ts lines=358:411
@source create-dlg title="Batch task creation dialog" path=src/dialog/create.ts lines=33:75
@source edit-dlg title="Task edit and monitor prompt dialog" path=src/dialog/edit.ts lines=24:80
@source content-scripts title="Injected page link extractor" path=src/content/find-links.ts lines=1:41
@source rpc title="Runtime message RPC proxy" path=src/util/webext/remote.ts lines=1:25

## What are the runtime components and how do they connect? {#architecture}

@architecture id=ext-arch title="Extension runtime architecture"
| panel | Panel UI (popup/tab/sidebar) | frontend | source:panel |
| dialogs | Create, Edit & Logs dialogs | frontend | source:create-dlg |
| content | Tab scripts (find links/media) | frontend | source:content-scripts |
| rpc | remoteProxy / registerRemoteHandler | messagebus | source:rpc |
| bg | BackgroundRemote & init | backend | source:bg-remote |
| monitor | Download monitor (webRequest) | backend | source:monitor |
| task | MultithreadedTask engine | backend | source:mt-task |
| conn | Connection (Streams / StreamFilter) | backend | source:conn |
| store | ChunkStorage (IndexedDB) | database | source:storage |
| ff | Firefox browser.downloads | external | source:mt-save |
| server | Origin HTTP server | external | source:conn |
| panel > rpc | task actions | default |
| dialogs > rpc | create / edit task | default |
| content > dialogs | extracted URLs | dashed |
| rpc > bg | sendMessage RPC | emphasis |
| bg > rpc | TaskSyncRemote | dashed |
| bg > task | lifecycle calls | emphasis |
| monitor > task | intercepted GET | default |
| monitor > dialogs | Port prompt | dashed |
| task > conn | parallel Range fetch | emphasis |
| conn > server | HTTP GET + Range | default |
| task > store | write chunks | emphasis |
| task > ff | Blob download | default |

The background page runs the download engine, while the popup panel and dialogs render state pushed through `TaskSyncRemote`.[](source:panel) When `monitorDownload` is enabled, `monitor.ts` intercepts `onHeadersReceived` and either queues a task directly or opens `dialog/edit.html` over a runtime `Port`.[](source:monitor)

## How does a multithreaded download execute end to end? {#download-flow}

@sequence id=download-seq title="Download execution and file assembly"
| actor ui | UI or Monitor | frontend | source:panel |
| actor task | MultithreadedTask | backend | source:mt-task |
| actor conn | Connection | backend | source:conn |
| actor store | ChunkStorage | database | source:storage |
| actor ff | browser.downloads | external | source:mt-save |
| phase | Probe & split |
| ui | task | start() |
| task | conn | Initial GET (position 0) | emphasis |
| conn | task | ConnectionInfo (totalSize, acceptRanges) | return |
| task | conn | Range GET (bisected chunks) | emphasis |
| phase | 1s pipe & flush loop |
| conn | task | prepare() + read() Uint8Array | return |
| task | store | write() + periodic flush() |
| phase | Verify & save |
| task | store | readSlices() for SHA-1 / SHA-256 |
| task | ff | downloads.download(blobURL) | emphasis |
| ff | task | complete / error event | return |

@steps id=download-steps
| probe | MultithreadedTask | Sends one initial request first to inspect `Content-Length`, `Accept-Ranges`, and `Content-Disposition`. | download-seq | task |
| split | MultithreadedTask | Fills unstarted chunk gaps first, then bisects the largest active chunks down to `minChunkSize`. | download-seq | task |
| pipe | Connection | A 1-second `Timer` calls `prepare()`, reads buffered bytes, enforces timeouts, and flushes to IndexedDB. | download-seq | conn |
| save | browser.downloads | Verifies optional SHA-1/SHA-256 checksums, builds a `File` Blob URL, and hands final disk saving to Firefox. | download-seq | ff |

If the server omits `Accept-Ranges: bytes` or `Content-Length`, `canResume` stays false and the task runs on a single connection.[](source:mt-task)

## How do the transport and storage backends compare? {#backends}

| Layer | Implementation | Mechanism | Trade-off |
| --- | --- | --- | --- |
| Connection | `StreamsConnection` | `fetch()` `Response.body.getReader()` | Default when `ReadableStream` exists {good:Standard} |
| Connection | `StreamFilterConnection` | `webRequest.filterResponseData` | Fallback when stream reader unavailable {caution:Firefox-only} |
| ChunkStorage | `SegmentedFileChunkStorage` | IndexedDB object store `segments` blobs | Default; avoids `MutableFile` Firefox 75 bug {good:Default} |
| ChunkStorage | `MutableFileChunkStorage` | `IDBMutableFile` random-access file | Legacy option (`getFile` removed in FF 74) {caution:Legacy} |

@facts id=repo-facts
| Target runtime | Firefox >= 67.0 (Manifest V2) |
| Build pipeline | `node build.js` (`tsc`, `pug`, `stylus`, `cson2json`) |
| UI surfaces | Toolbar popup, tab, sidebar, dialogs, options |
| RPC mechanism | `remoteProxy` over `browser.runtime.sendMessage` |
| Checksum & i18n | `asmcrypto.js` (SHA-1/SHA-256), 7 CSON locales |

## How is the source tree laid out? {#layout}

@tree id=src-tree title="Repository src/ layout"
| src | src/ | - | source:manifest |
| bg | background/ (engine, monitor, storage) | src | source:bg-remote |
| panel | panel/ (task list & progress bars) | src | source:panel |
| dialog | dialog/ (create, edit, logs) | src | source:create-dlg |
| options | options/ (settings & custom CSS) | src | source:manifest |
| content | content/ (link & media finders) | src | source:content-scripts |
| common | common/ (TaskData, Settings, dark theme) | src | source:task-base |
| util | util/ (IndexedDB, RPC, i18n, promises) | src | source:rpc |
| lib | lib/ (asmcrypto.js) | src | source:mt-save |
| locales | _locales/ (7 CSON translation sets) | src | source:build |

@code id=rpc-code source=rpc language=ts
