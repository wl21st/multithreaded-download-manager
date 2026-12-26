"""Task 4.2: exercise duplicate-skip workflow in real Firefox with the built extension.

Run: npm run build && EXT_DIR="$PWD/dist" MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1 uv run --with selenium python scripts/firefox-skip-reasons-e2e.py

Scenarios (from openspec tasks.md 4.2):
  - URL matching a paused task and a downloaded history record
  - repeated URL in one batch
  - direct webpage (plain-click) skip
  - explicit override preserves the existing task and original options
"""
import functools
import http.server
import json
import os
import shutil
import socketserver
import sys
import tempfile
import time
import threading

from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.options import Options
from selenium.common.exceptions import JavascriptException

EXT_DIR = os.environ['EXT_DIR']
GECKO_ID = '{832f2e61-eeb8-427e-9d2c-fb2f31460026}'
EXT_UUID = '6f1d2c3a-1111-4222-8333-944455556666'
PORT = 8765
BASE = f'http://127.0.0.1:{PORT}'

results = []


def check(name, ok, detail=''):
    results.append((name, bool(ok)))
    print(('PASS' if ok else 'FAIL'), name, detail, flush=True)


def serve_fixtures():
    root = tempfile.mkdtemp(prefix='mdm-e2e-')
    for name in ['paused.bin', 'done.bin', 'batch.bin', 'direct.bin', 'override.bin']:
        with open(os.path.join(root, name), 'wb') as f:
            f.write(b'x' * 2048)
    with open(os.path.join(root, 'page.html'), 'w') as f:
        f.write(
            '<!doctype html><title>e2e</title><body>'
            f'<a id="paused" href="{BASE}/paused.bin">paused</a><br>'
            f'<a id="done" href="{BASE}/done.bin">done</a><br>'
            f'<a id="direct" href="{BASE}/direct.bin">direct</a>'
            '</body>'
        )
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=root)
    handler.log_message = lambda *a, **k: None
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.ThreadingTCPServer(('127.0.0.1', PORT), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return root, httpd


RPC_JS = """
const done = arguments[arguments.length - 1];
const [name, args] = [arguments[0], arguments[1]];
browser.runtime.sendMessage({ remoteProxyId: 'BackgroundRemote', name, args })
  .then(r => done({ ok: r }), e => done({ error: String(e) }));
"""


def rpc(driver, name, args):
    res = driver.execute_async_script(RPC_JS.replace('arguments[0], arguments[1]', 'arguments[0], arguments[1]'), name, args)
    if 'error' in res:
        raise RuntimeError(res['error'])
    return res['ok']


def task_data(url, state):
    return {
        'type': 'MultithreadedTask',
        'url': url,
        'submittedUrl': url,
        'state': state,
        'creationDate': '2026-12-25T00:00:00.000Z',
        'inum': 1,
        'filenameTemplate': '*name*',
        'storageAPI': 'SegmentedFile',
        'maxThreads': 4,
        'minChunkSize': 1024,
        'maxRetries': 5,
    }


def reasons_of(result):
    return result.get('reasons', []) if result and result.get('outcome') == 'duplicate' else []


def kinds(result):
    return sorted(r['kind'] + ':' + r.get('state', r.get('status', '')) for r in reasons_of(result))


def open_extension_tab(driver, url):
    driver.set_context('chrome')
    try:
        driver.execute_script(
            "const t = gBrowser.addTab(arguments[0], {"
            "triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()});"
            "gBrowser.selectedTab = t;", url)
    finally:
        driver.set_context('content')
    import time
    prefix = url.split('/dialog')[0]
    for _ in range(100):
        for handle in driver.window_handles:
            driver.switch_to.window(handle)
            if driver.current_url.startswith(prefix):
                return
        time.sleep(0.1)
    raise RuntimeError(f'extension page did not load: {driver.current_url}')


def main():
    root, httpd = serve_fixtures()
    opts = Options()
    opts.add_argument('-headless')
    opts.set_preference('extensions.webextensions.uuids', json.dumps({GECKO_ID: EXT_UUID}))
    driver = webdriver.Firefox(options=opts)
    try:
        driver.install_addon(EXT_DIR, temporary=True)
        ext = f'moz-extension://{EXT_UUID}'
        open_extension_tab(driver, f'{ext}/dialog/create.html')
        driver.set_script_timeout(30)

        # Enable plain-click direct downloads (content script + background handler).
        driver.execute_async_script(
            "const done = arguments[arguments.length - 1];"
            "browser.storage.local.set({ plainClickDownload: true, optionClickDownload: false })"
            ".then(() => done(true), e => done(String(e)));"
        )

        # Seed a paused task and a downloaded history record for the same URL.
        paused = rpc(driver, 'createTasks', [[task_data(f'{BASE}/paused.bin', 'paused')]])
        check('seed paused task created', paused[0].get('outcome') == 'created', json.dumps(paused))
        paused_id = paused[0]['taskId']
        csv = (f'url,status,filename\n{BASE}/done.bin,downloaded,done.bin\n'
               f'{BASE}/paused.bin,downloaded,paused.bin\n')
        rpc(driver, 'importDownloadHistoryCsv', [csv])
        original = rpc(driver, 'getTaskData', [paused_id])

        # 1. Mixed batch: paused URL, downloaded URL, repeated new URL.
        batch = rpc(driver, 'createTasks', [[
            task_data(f'{BASE}/paused.bin', 'paused'),
            task_data(f'{BASE}/done.bin', 'paused'),
            task_data(f'{BASE}/batch.bin', 'paused'),
            task_data(f'{BASE}/batch.bin', 'paused'),
        ]])
        check('paused URL skipped with both paused-task and downloaded-history reasons',
              {'task:paused', 'history:downloaded'} <= set(kinds(batch[0])), kinds(batch[0]))
        check('downloaded URL skipped with history:downloaded reason',
              batch[1].get('outcome') == 'duplicate' and 'history:downloaded' in kinds(batch[1]), kinds(batch[1]))
        check('first copy of repeated URL is created',
              batch[2].get('outcome') == 'created', json.dumps(batch[2]))
        check('second copy in same batch skipped as in-flight',
              'in-flight:' in kinds(batch[3]), json.dumps(batch[3]))

        # 2. Explicit override for one entry keeps the existing paused task untouched.
        ov = rpc(driver, 'createTasks', [[task_data(f'{BASE}/paused.bin', 'paused')]])
        check('plain submission of paused URL still skipped', ov[0].get('outcome') == 'duplicate')
        forced_data = {**task_data(f'{BASE}/paused.bin', 'paused'), 'filenameTemplate': 'forced.bin', 'inum': 3}
        forced = rpc(driver, 'createTasks', [[forced_data], None, {'overrideDuplicates': True}])
        check('override admits the entry', forced[0].get('outcome') == 'created', json.dumps(forced))
        forced_id = forced[0]['taskId']
        forced_task = rpc(driver, 'getTaskData', [forced_id])
        check('override preserves the requested options on a separate task',
              forced_id != paused_id and all(forced_task[key] == forced_data[key]
                                             for key in ('state', 'filenameTemplate', 'inum')))
        check('override leaves the original task unchanged', rpc(driver, 'getTaskData', [paused_id]) == original)

        # 3. Direct webpage skip via real (trusted) click on the paused link.
        tab = driver.current_window_handle
        driver.switch_to.new_window('tab')
        driver.get(f'{BASE}/page.html')
        handles_before = len(driver.window_handles)
        driver.find_element(By.ID, 'paused').click()  # plain WebDriver click is trusted
        feedback = None
        for _ in range(40):
            feedback = driver.execute_script(
                "const el = document.querySelector('[data-mdm-download-status]');"
                "return el ? el.textContent : null;")
            if feedback:
                break
            driver.implicitly_wait(0.1)
        check('direct skip shows on-page feedback', bool(feedback), repr(feedback))
        check('feedback names the paused-task reason',
              feedback is not None and 'Paused in the download list' in feedback, repr(feedback))
        check('feedback gives the manager dialog as a fallback',
              feedback is not None and 'Create a download task' in feedback and 'Download anyway' in feedback,
              repr(feedback))
        check('direct skip does not auto-open a dialog',
              len(driver.window_handles) == handles_before, f'{len(driver.window_handles)} vs {handles_before}')
        driver.close()
        driver.switch_to.window(tab)

        # 4. Dialog: duplicate entry stays visible with Download anyway, then is cleared.
        driver.implicitly_wait(2)
        driver.execute_async_script(
            "const done = arguments[arguments.length - 1];"
            "const input = document.querySelector('.address-input');"
            "input.value = arguments[0];"
            "document.querySelector('form.task-form .submit').click();"
            "setTimeout(() => done(true), 1500);", f'{BASE}/paused.bin')
        dup_rows = driver.execute_script(
            "return document.querySelectorAll('.submission-duplicates li').length;")
        check('dialog keeps the skipped entry visible', dup_rows == 1, f'rows={dup_rows}')
        handles_before_anyway = len(driver.window_handles)
        try:
            driver.execute_script("document.querySelector('.submission-duplicates .download-anyway').click()")
        except JavascriptException:
            pass  # the dialog closes itself once its last entry is cleared
        time.sleep(2)
        check('Download anyway clears the last entry and the dialog closes',
              len(driver.window_handles) == handles_before_anyway - 1,
              f'{len(driver.window_handles)} vs {handles_before_anyway}')
        open_extension_tab(driver, f'{ext}/dialog/create.html')
        driver.execute_async_script("const done = arguments[arguments.length - 1]; setTimeout(() => done(true), 10);")
        check('original paused task still unchanged after dialog override',
              rpc(driver, 'getTaskData', [paused_id]) == original)
    finally:
        driver.quit()
        httpd.shutdown()
        shutil.rmtree(root, ignore_errors=True)

    failed = [n for n, ok in results if not ok]
    print(f'\n{len(results) - len(failed)}/{len(results)} checks passed')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
