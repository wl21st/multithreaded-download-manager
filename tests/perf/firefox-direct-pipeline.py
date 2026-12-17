"""macOS benchmark: npm run build && uv run --with selenium python tests/perf/firefox-direct-pipeline.py."""
import http.server
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time

from selenium import webdriver
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import WebDriverWait

ROOT = pathlib.Path(__file__).resolve().parents[2]
THREADS = int(os.environ.get("MDM_BENCH_THREADS", 4))
PAYLOAD = bytes(range(256)) * (int(os.environ.get("MDM_BENCH_MIB", 32)) * 4096)
TASKS = 3
HARNESS = """
import { Task } from './background/task.js';
import { TaskData } from './common/task-data.js';
import { localSettings } from './background/settings.js';
import { nativeHostClient } from './background/native-host-client.js';

await Task.initialization;
window.directBench = {
    async prepare(destination) {
        await localSettings.post({ destinationMode: 'explicitFolder', destinationPath: destination,
            destinationSubfolder: '', connectionAPI: 'Streams' });
        return (await nativeHostClient.ping()).pid;
    },
    async start(base, count, threads) {
        await Promise.all(Array.from({length: count}, (_, i) => Task.create({
            ...TaskData.default(), url: base + '/bench-' + i + '.bin',
            filenameTemplate: 'bench-' + i + '.bin', maxThreads: threads, minChunkSize: 64, maxRetries: 2,
        })));
    },
    states() { return Task.list.map(({data}) => [data.state, data.error]); },
};
"""


class RangeHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        request_range = self.headers.get("Range")
        start = 0
        end = len(PAYLOAD)
        if request_range:
            match = re.fullmatch(r"bytes=(\d+)-(\d*)", request_range)
            if not match:
                self.send_error(416)
                return
            start = int(match[1])
            if match[2]:
                end = min(end, int(match[2]) + 1)
            if start >= end:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{len(PAYLOAD)}")
                self.end_headers()
                return
        self.send_response(206 if request_range else 200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start))
        if request_range:
            self.send_header("Content-Range", f"bytes {start}-{end - 1}/{len(PAYLOAD)}")
        self.end_headers()
        try:
            for offset in range(start, end, 32 * 1024):
                data = PAYLOAD[offset:min(end, offset + 32 * 1024)]
                self.wfile.write(data)
                with self.server.payload_lock:
                    self.server.payload_bytes += len(data)
                time.sleep(0.001)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, *_):
        pass


class RangeServer(http.server.ThreadingHTTPServer):
    request_queue_size = 128

    def __init__(self, *args):
        self.payload_lock = threading.Lock()
        self.payload_bytes = 0
        super().__init__(*args)


def process_cpu(browser_pid, host_pid):
    rows = {}
    for line in subprocess.check_output(["ps", "-ax", "-o", "pid=,ppid=,time="], text=True).splitlines():
        pid, parent, cpu = line.split()
        seconds = 0
        for part in cpu.split(":"):
            seconds = seconds * 60 + float(part)
        rows[int(pid)] = (int(parent), seconds)
    browser = {browser_pid: rows[browser_pid][1]}
    while True:
        children = {pid: cpu for pid, (parent, cpu) in rows.items()
                    if parent in browser and pid not in browser and pid != host_pid}
        if not children:
            return browser, rows[host_pid][1]
        browser.update(children)


def benchmark(driver, extension, destination, server_url):
    addon = driver.install_web_extension(str(extension), permanent=False)
    with driver.context("chrome"):
        uuid = driver.execute_script("""
            return JSON.parse(Services.prefs.getStringPref('extensions.webextensions.uuids'))[arguments[0]];
        """, addon.id)
    driver.get(f"moz-extension://{uuid}/options/options.html")
    wait = WebDriverWait(driver, 60, poll_frequency=0.02)
    wait.until(lambda d: d.execute_async_script("""
        const done = arguments[0];
        browser.runtime.getBackgroundPage().then(bg => done(Boolean(bg.directBench)), () => done(false));
    """))

    def call(method, *args):
        result = driver.execute_async_script("""
            const [method, args, done] = arguments;
            browser.runtime.getBackgroundPage()
                .then(bg => bg.directBench[method](...args))
                .then(value => done({value}), error => done({error: String(error)}));
        """, method, list(args))
        if "error" in result:
            raise RuntimeError(result["error"])
        return result.get("value")

    def completed(_):
        states = call("states")
        if any(state == "failed" for state, _ in states):
            raise RuntimeError(states)
        return len(states) == TASKS and all(state == "completed" for state, _ in states)

    host_pid = call("prepare", str(destination))
    browser_pid = driver.capabilities["moz:processID"]
    browser_before, host_before = process_cpu(browser_pid, host_pid)
    start = time.monotonic()
    call("start", server_url, TASKS, THREADS)
    wait.until(completed)
    elapsed = time.monotonic() - start
    browser_after, host_after = process_cpu(browser_pid, host_pid)
    if browser_before.keys() - browser_after.keys():
        raise RuntimeError("Firefox subprocesses exited during the CPU sample")
    browser_cpu = sum(cpu - browser_before.get(pid, 0) for pid, cpu in browser_after.items())
    host_cpu = host_after - host_before
    for i in range(TASKS):
        if (destination / f"bench-{i}.bin").read_bytes() != PAYLOAD:
            raise RuntimeError(f"File contents differ for task {i}")
    mib = TASKS * len(PAYLOAD) / 1024**2
    print(f"Firefox {driver.capabilities['browserVersion']}, {TASKS} tasks, {THREADS} connections/task")
    print(f"{mib:.0f} MiB in {elapsed:.3f} s ({mib / elapsed:.1f} MiB/s)")
    print(f"Firefox process tree CPU: {browser_cpu * 1000:.0f} ms ({browser_cpu / elapsed:.1%} of one core)")
    print(f"Native helper CPU: {host_cpu * 1000:.0f} ms ({host_cpu / elapsed:.1%} of one core)")


def main():
    dist = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "dist"
    with tempfile.TemporaryDirectory(prefix="mdm-firefox-bench-") as directory:
        root = pathlib.Path(directory)
        extension = root / "extension"
        shutil.copytree(dist, extension)
        (extension / "direct-bench.js").write_text(HARNESS, encoding="utf-8")
        background = extension / "background" / "background.html"
        with background.open("a", encoding="utf-8") as html:
            html.write('<script type="module" src="../direct-bench.js"></script>')
        destination = root / "downloads"
        destination.mkdir()
        options = Options()
        options.add_argument("-headless")
        options.set_preference("network.http.max-persistent-connections-per-server", max(6, TASKS * THREADS))
        driver_path = next(pathlib.Path.home().glob(".cache/selenium/geckodriver/mac-*/**/geckodriver"), None)
        service = Service(executable_path=str(driver_path) if driver_path else None,
                          service_args=["--allow-system-access"])

        with RangeServer(("127.0.0.1", 0), RangeHandler) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                with webdriver.Firefox(options=options, service=service) as driver:
                    benchmark(driver, extension, destination, f"http://127.0.0.1:{server.server_port}")
                    with server.payload_lock:
                        print(f"Origin payload sent: {server.payload_bytes / 1024**2:.1f} MiB")
            finally:
                server.shutdown()


if __name__ == "__main__":
    main()
