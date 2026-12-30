"""Optional live check: node build && uv run --with selenium python tests/firefox-filename-smoke.py.

Uses a temporary Firefox profile, extension copy, HTTP server and download folder.
Mocks locale availability using Mozilla's locale-switching test API; no UI language
packs are installed. Actual browser.i18n lookups use the extension catalogs.
No user profile is opened or changed. Requires installed Firefox and geckodriver
(Selenium Manager can obtain the latter). All created files are temporary.
"""
import argparse
import hashlib
import http.server
import json
import pathlib
import shutil
import tempfile
import threading
import time

from selenium import webdriver
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service

ROOT = pathlib.Path(__file__).resolve().parents[1]
PAYLOAD = bytes(range(256)) * 4
HARNESS = r'''
import { Task } from './background/task.js';
import { MultithreadedTask } from './background/multithreaded-task.js';
import { TaskData } from './common/task-data.js';
import { localSettings } from './background/settings.js';
import { sanitizeFilenamePath } from './common/filename-sanitize.js';
await MultithreadedTask.initialization;
await localSettings.post({ keepCompletedTasksContent: false, saveFileTo: 'downloadFolder',
    showNotificationOnAllCompleted: false, playSoundOnAllCompleted: false });
window.filenameSmoke = {
    async create(url, template) {
        const task = await Task.create({ ...TaskData.default(), state: 'paused', url,
            filenameTemplate: template, storageAPI: 'SegmentedFile', maxThreads: 1, minChunkSize: 1, maxRetries: 0 });
        void task.start();
        return task.id;
    },
    data(id) { return { ...Task.get(id).data }; },
    async retry(id, template) {
        const task = Task.get(id);
        task.editData({ filenameTemplate: template });
        await Promise.all([task.start(), task.start()]);
        return { ...task.data };
    },
    async downloads() { return browser.downloads.search({}); },
    locale() { return { locale: browser.i18n.getUILanguage(),
        recovery: browser.i18n.getMessage('saveRecovery'),
        existing: browser.i18n.getMessage('extensionName') }; },
    sanitize(name) { return sanitizeFilenamePath(name, 'mac'); },
};
'''


class Handler(http.server.BaseHTTPRequestHandler):
    requests = 0

    def do_GET(self):
        type(self).requests += 1
        self.send_response(200)
        self.send_header('Content-Length', str(len(PAYLOAD)))
        self.send_header('Content-Type', 'application/octet-stream')
        self.send_header('Accept-Ranges', 'none')
        self.end_headers()
        self.wfile.write(PAYLOAD)

    def log_message(self, *_):
        pass


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=pathlib.Path)
    args = parser.parse_args()
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    results = {'payload_sha256': hashlib.sha256(PAYLOAD).hexdigest(), 'exports': [], 'locales': []}
    try:
        with tempfile.TemporaryDirectory(prefix='mdm-firefox-filename-') as td:
            temp = pathlib.Path(td)
            extension = temp / 'extension'
            shutil.copytree(ROOT / 'dist', extension)
            (extension / 'filename-smoke.js').write_text(HARNESS)
            downloads = temp / 'downloads'
            downloads.mkdir()
            for locale in ['fr', 'zh-CN', 'zh-TW']:
                opts = Options()
                opts.add_argument('-headless')
                opts.set_preference('intl.locale.requested', locale)
                opts.set_preference('browser.download.dir', str(downloads))
                opts.set_preference('browser.download.folderList', 2)
                opts.set_preference('browser.download.useDownloadDir', True)
                opts.set_preference('browser.download.alwaysOpenPanel', False)
                driver = webdriver.Firefox(options=opts, service=Service(service_args=['--allow-system-access']))
                try:
                    results['firefox_version'] = driver.capabilities['browserVersion']
                    driver.set_context('chrome')
                    driver.execute_script('''
                        // Make test locales available in this isolated profile only.
                        Services.locale.availableLocales = [...new Set([
                            ...Services.locale.availableLocales, arguments[0]])];
                        Services.locale.requestedLocales = [arguments[0]];
                    ''', locale)
                    addon_id = driver.install_addon(str(extension), temporary=True)
                    uuid = driver.execute_script(
                        'return JSON.parse(Services.prefs.getStringPref("extensions.webextensions.uuids"))[arguments[0]];', addon_id)
                    driver.set_context('content')
                    driver.get(f'moz-extension://{uuid}/panel/panel.html')
                    driver.set_script_timeout(30)
                    loaded = driver.execute_async_script('''
                        const done = arguments[0];
                        browser.runtime.getBackgroundPage().then(bg => {
                            const script = bg.document.createElement('script');
                            script.type = 'module'; script.src = bg.browser.runtime.getURL('filename-smoke.js');
                            script.onload = () => done(true); script.onerror = () => done(false);
                            bg.document.head.append(script);
                        }).catch(e => done({error: String(e)}));
                    ''')
                    assert loaded is True, loaded
                    deadline = time.monotonic() + 10
                    while time.monotonic() < deadline:
                        ready = driver.execute_async_script('''
                            const done = arguments[0];
                            browser.runtime.getBackgroundPage().then(bg => {
                                const w = bg.wrappedJSObject || bg;
                                done({ready: !!w.filenameSmoke, location: bg.location.pathname});
                            });
                        ''')
                        if ready['ready']:
                            break
                        time.sleep(0.05)
                    assert ready['ready'], ready

                    def call(method, *values):
                        result = driver.execute_async_script('''
                            const [method, values, done] = arguments;
                            browser.runtime.getBackgroundPage()
                                .then(bg => (bg.wrappedJSObject || bg).filenameSmoke[method](...values))
                                .then(value => done({value}), error => done({error: String(error)}));
                        ''', method, list(values))
                        assert 'error' not in result, result
                        return result['value']

                    locale_result = call('locale')
                    locale_result['requested'] = locale
                    results['locales'].append(locale_result)
                    if locale == 'fr':
                        assert locale_result['recovery'].startswith('Completed data is retained.'), locale_result
                    else:
                        assert not locale_result['recovery'].startswith('Completed data is retained.'), locale_result
                    if locale != 'fr':
                        continue

                    def wait_task(task_id, expected):
                        deadline = time.monotonic() + 15
                        while time.monotonic() < deadline:
                            data = call('data', task_id)
                            if data['state'] == expected:
                                return data
                            if data['state'] == 'failed' and expected != 'failed':
                                raise AssertionError(data)
                            time.sleep(0.05)
                        raise AssertionError(f'task {task_id} did not reach {expected}: {data}')

                    names = ['中文_日本語_한글.zip', '𠀀_한_é　　全角！.zip',
                             '中文\u200b\u202e.z ip', '中文.desktop', '中' * 150 + '.zip', 'é.zip', 'é.zip',
                             '中文_日本語_한글.zip']
                    for name in names:
                        task_id = call('create', f'http://127.0.0.1:{server.server_port}/payload', name)
                        data = wait_task(task_id, 'completed')
                        item = next(v for v in call('downloads') if v['id'] == data['fileAccessId'])
                        path = pathlib.Path(item['filename'])
                        assert path.read_bytes() == PAYLOAD
                        expected = call('sanitize', name)
                        # APFS may represent canonically equivalent names differently;
                        # browser uniquify must preserve both payloads without overwrite.
                        assert path.name == expected or '(' in path.name, (path.name, expected)
                        results['exports'].append({'requested': name, 'exported': data['filename'],
                                                   'saved_leaf': path.name, 'bytes': path.stat().st_size})
                    assert len({v['saved_leaf'] for v in results['exports']}) == len(names)
                    (downloads / 'blocked').write_text('a file prevents directory creation')
                    task_id = call('create', f'http://127.0.0.1:{server.server_port}/payload', 'blocked/中文.zip')
                    failed = wait_task(task_id, 'failed')
                    assert failed['finalizationReady'] is True, failed
                    before = Handler.requests
                    driver.get(f'moz-extension://{uuid}/dialog/edit.html?id={task_id}')
                    deadline = time.monotonic() + 5
                    while time.monotonic() < deadline:
                        fields = driver.execute_script('''
                            const hint = document.querySelector('.save-recovery');
                            return {visible: hint && !hint.hidden,
                                filenameEditable: !document.querySelector('[data-key="filenameTemplate"]').readOnly,
                                urlReadOnly: document.querySelector('[data-key="url"]').readOnly};
                        ''')
                        if fields['visible']:
                            break
                        time.sleep(0.05)
                    assert all(fields.values()), fields
                    results['recovery_ui'] = fields
                    retried = call('retry', task_id, 'recovered/日本語_한글.zip')
                    assert retried['state'] == 'completed', retried
                    assert Handler.requests == before, (before, Handler.requests)
                    saved = downloads / 'recovered/日本語_한글.zip'
                    assert saved.read_bytes() == PAYLOAD
                    driver.get(f'moz-extension://{uuid}/dialog/edit.html?id={task_id}')
                    results['recovery'] = {'initial_failure': 'destination parent is a file',
                                           'retained_bytes': failed['totalSize'],
                                           'new_payload_requests': Handler.requests - before,
                                           'state': retried['state'], 'bytes_verified': True}
                finally:
                    driver.quit()
    finally:
        server.shutdown()
        server.server_close()
    results['payload_requests'] = Handler.requests
    report = json.dumps(results, ensure_ascii=True, indent=2)
    print(report)
    if args.output:
        args.output.write_text(report + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
