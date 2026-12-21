"""Real Firefox Selenium integration test for panel selection bar and state filter (Task 4.2).

Run: npm run build && uv run --with selenium python tests/firefox-panel-selection-smoke.py
"""
import argparse
import http.server
import json
import pathlib
import shutil
import tempfile
import threading
import time

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service

ROOT = pathlib.Path(__file__).resolve().parents[1]
HARNESS = r'''
import { Task } from './background/task.js';
import { MultithreadedTask } from './background/multithreaded-task.js';
import { TaskData } from './common/task-data.js';
import { localSettings } from './background/settings.js';
await MultithreadedTask.initialization;
await localSettings.post({
    enableTaskSelection: true,
    skipConfirmRemoveTask: true,
    skipConfirmDeleteFile: true,
    showNotificationOnAllCompleted: false,
    playSoundOnAllCompleted: false,
    simultaneousTasks: 10,
    theme: 'light',
});
window.panelSmoke = {
    async createTask(overrides) {
        const task = await Task.create({
            ...TaskData.default(),
            state: 'paused',
            url: 'http://127.0.0.1/file',
            filename: 'file.bin',
            filenameTemplate: '*name*',
            maxThreads: 1,
            minChunkSize: 1,
            maxRetries: 0,
            ...overrides,
        });
        return task.id;
    },
    getTaskState(id) {
        const task = Task.get(id);
        return task ? task.data.state : null;
    },
    listTaskIds() {
        return Task.list.map(t => t.id);
    },
    async setTheme(theme) {
        await localSettings.post({ theme });
    },
    async clearAll() {
        for (const t of [...Task.list]) {
            await t.remove();
        }
    },
};
'''


class SlowHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Length', str(1024 * 1024 * 10))
        self.send_header('Content-Type', 'application/octet-stream')
        self.send_header('Accept-Ranges', 'bytes')
        self.end_headers()
        chunk = b'x' * 1024
        try:
            for _ in range(100):
                self.wfile.write(chunk)
                self.wfile.flush()
                time.sleep(0.2)
        except Exception:
            pass

    def log_message(self, *_):
        pass


def wait_until(fn, timeout=10.0, msg='Condition timed out'):
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        last = fn()
        if last:
            return last
        time.sleep(0.05)
    raise AssertionError(f'{msg} (last={last!r})')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=pathlib.Path)
    args = parser.parse_args()

    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), SlowHandler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base_http = f'http://127.0.0.1:{server.server_port}'
    results = {}

    try:
        with tempfile.TemporaryDirectory(prefix='mdm-firefox-panel-sel-') as td:
            temp = pathlib.Path(td)
            extension = temp / 'extension'
            shutil.copytree(ROOT / 'dist', extension)
            (extension / 'panel-smoke.js').write_text(HARNESS, encoding='utf-8')
            downloads = temp / 'downloads'
            downloads.mkdir()

            opts = Options()
            opts.add_argument('-headless')
            opts.set_preference('browser.download.dir', str(downloads))
            opts.set_preference('browser.download.folderList', 2)
            opts.set_preference('browser.download.useDownloadDir', True)
            opts.set_preference('browser.download.alwaysOpenPanel', False)

            driver = webdriver.Firefox(
                options=opts,
                service=Service(service_args=['--allow-system-access']),
            )
            try:
                results['firefox_version'] = driver.capabilities['browserVersion']
                addon_id = driver.install_addon(str(extension), temporary=True)
                driver.set_context('chrome')
                uuid = driver.execute_script(
                    'return JSON.parse(Services.prefs.getStringPref("extensions.webextensions.uuids"))[arguments[0]];',
                    addon_id,
                )
                driver.set_context('content')
                driver.set_script_timeout(30)

                panel_url = f'moz-extension://{uuid}/panel/panel.html'
                driver.get(panel_url)
                wait_until(
                    lambda: driver.execute_script('return document.readyState === "complete";'),
                    msg='panel did not load',
                )

                loaded = driver.execute_async_script('''
                    const done = arguments[0];
                    browser.runtime.getBackgroundPage().then(bg => {
                        const script = bg.document.createElement('script');
                        script.type = 'module';
                        script.src = bg.browser.runtime.getURL('panel-smoke.js');
                        script.onload = () => done(true);
                        script.onerror = () => done(false);
                        bg.document.head.append(script);
                    }).catch(e => done({ error: String(e) }));
                ''')
                assert loaded is True, loaded
                wait_until(lambda: driver.execute_async_script('''
                    const done = arguments[0];
                    browser.runtime.getBackgroundPage().then(bg => {
                        const w = bg.wrappedJSObject || bg;
                        done(Boolean(w.panelSmoke));
                    });
                '''), msg='panelSmoke did not initialize')

                def call(method, *values):
                    res = driver.execute_async_script('''
                        const [method, values, done] = arguments;
                        browser.runtime.getBackgroundPage()
                            .then(bg => (bg.wrappedJSObject || bg).panelSmoke[method](...values))
                            .then(value => done({ value }), error => done({ error: String(error) }));
                    ''', method, list(values))
                    assert 'error' not in res, res
                    return res['value']

                # Seed 4 tasks in distinct states
                id_paused = call('createTask', {
                    'state': 'paused',
                    'filename': 'ubuntu-paused.iso',
                    'url': f'{base_http}/ubuntu-paused.iso',
                })
                id_failed = call('createTask', {
                    'state': 'failed',
                    'filename': 'ubuntu-failed.iso',
                    'url': f'{base_http}/ubuntu-failed.iso',
                })
                id_completed = call('createTask', {
                    'state': 'completed',
                    'filename': 'debian-done.iso',
                    'url': f'{base_http}/debian-done.iso',
                })
                id_downloading = call('createTask', {
                    'state': 'downloading',
                    'filename': 'fedora-active.iso',
                    'url': f'{base_http}/fedora-active.iso',
                })

                # Wait for enable-selection class and all 4 task elements
                wait_until(lambda: driver.execute_script('''
                    return document.documentElement.classList.contains('enable-selection')
                        && document.querySelectorAll('.task').length === 4;
                '''), msg='Tasks did not render with selection enabled')

                # 1. Verify permanent toolbar .selection-tool icons are gone & selection bar is hidden initially
                init_state = driver.execute_script('''
                    return {
                        toolbarSelectionTools: document.querySelectorAll('#toolbar .selection-tool').length,
                        barHidden: document.getElementById('selection-bar').hidden,
                        stateChipCount: document.querySelectorAll('#task-state-filter .state-filter-chip').length,
                        allPressed: document.querySelector('[data-state-filter="all"]').getAttribute('aria-pressed'),
                    };
                ''')
                assert init_state['toolbarSelectionTools'] == 0, init_state
                assert init_state['barHidden'] is True, init_state
                assert init_state['stateChipCount'] == 5, init_state
                assert init_state['allPressed'] == 'true', init_state
                results['initial_state'] = init_state

                # 2. Selection bar appears, updates count & action eligibility
                driver.find_element(By.ID, f'x-task-{id_paused}').click()
                paused_sel = driver.execute_script('''
                    return {
                        hidden: document.getElementById('selection-bar').hidden,
                        count: document.getElementById('selection-count').textContent,
                        startDisabled: document.getElementById('start-selected').disabled,
                        pauseDisabled: document.getElementById('pause-selected').disabled,
                        removeDisabled: document.getElementById('remove-selected').disabled,
                    };
                ''')
                assert paused_sel['hidden'] is False, paused_sel
                assert paused_sel['count'] == '1 selected', paused_sel
                assert paused_sel['startDisabled'] is False, paused_sel
                assert paused_sel['pauseDisabled'] is True, paused_sel
                assert paused_sel['removeDisabled'] is False, paused_sel

                # Clicking completed task switches selection -> start & pause disabled, remove enabled
                driver.find_element(By.ID, f'x-task-{id_completed}').click()
                comp_sel = driver.execute_script('''
                    return {
                        count: document.getElementById('selection-count').textContent,
                        startDisabled: document.getElementById('start-selected').disabled,
                        pauseDisabled: document.getElementById('pause-selected').disabled,
                        removeDisabled: document.getElementById('remove-selected').disabled,
                    };
                ''')
                assert comp_sel['count'] == '1 selected', comp_sel
                assert comp_sel['startDisabled'] is True, comp_sel
                assert comp_sel['pauseDisabled'] is True, comp_sel
                assert comp_sel['removeDisabled'] is False, comp_sel

                # Clear selection button hides selection bar
                driver.find_element(By.ID, 'clear-selection').click()
                assert driver.execute_script('return document.getElementById("selection-bar").hidden;') is True

                # 3. State filter chips combined with keyword filter
                # Select paused task first, then switch to Failed chip -> paused task hidden & auto-deselected
                driver.find_element(By.ID, f'x-task-{id_paused}').click()
                driver.find_element(By.CSS_SELECTOR, '[data-state-filter="failed"]').click()
                failed_state = driver.execute_script('''
                    const visible = [...document.querySelectorAll('.task:not([hidden])')].map(el => el.id);
                    return {
                        visible,
                        selectedCount: document.querySelectorAll('.task.selected').length,
                        barHidden: document.getElementById('selection-bar').hidden,
                        pressed: document.querySelector('[data-state-filter="failed"]').getAttribute('aria-pressed'),
                    };
                ''')
                assert failed_state['visible'] == [f'x-task-{id_failed}'], failed_state
                assert failed_state['selectedCount'] == 0, failed_state
                assert failed_state['barHidden'] is True, failed_state
                assert failed_state['pressed'] == 'true', failed_state

                # Combine Failed + keyword "debian" -> empty filtered state
                filter_input = driver.find_element(By.ID, 'task-filter-input')
                filter_input.send_keys('debian')
                empty_state = driver.execute_script('''
                    return {
                        visibleCount: document.querySelectorAll('.task:not([hidden])').length,
                        emptyFilteredHidden: document.getElementById('empty-filtered-tasks').hidden,
                    };
                ''')
                assert empty_state['visibleCount'] == 0, empty_state
                assert empty_state['emptyFilteredHidden'] is False, empty_state

                # Clear keyword and type "ubuntu" under Failed -> matches only failed ubuntu task
                filter_input.send_keys(Keys.COMMAND, 'a')
                # Verify Cmd+A inside filter input did NOT select tasks
                assert driver.execute_script('return document.querySelectorAll(".task.selected").length;') == 0
                filter_input.clear()
                filter_input.send_keys('ubuntu')
                assert driver.execute_script(
                    'return [...document.querySelectorAll(".task:not([hidden])")].map(el => el.id);'
                ) == [f'x-task-{id_failed}']

                # Switch to All with keyword "ubuntu" -> matches paused + failed ubuntu tasks
                driver.find_element(By.CSS_SELECTOR, '[data-state-filter="all"]').click()
                ubuntu_all = driver.execute_script(
                    'return [...document.querySelectorAll(".task:not([hidden])")].map(el => el.id).sort();'
                )
                assert ubuntu_all == sorted([f'x-task-{id_paused}', f'x-task-{id_failed}']), ubuntu_all

                # 4. Ctrl/Cmd+A outside input selects only visible matching tasks; Escape clears selection
                driver.execute_script('document.activeElement?.blur();')
                driver.execute_script('''
                    document.body.dispatchEvent(new KeyboardEvent('keydown', {
                        key: 'a', ctrlKey: true, bubbles: true, cancelable: true,
                    }));
                ''')
                sel_after_ctrl_a = driver.execute_script('''
                    return {
                        selectedIds: [...document.querySelectorAll('.task.selected')].map(el => el.id).sort(),
                        barHidden: document.getElementById('selection-bar').hidden,
                        count: document.getElementById('selection-count').textContent,
                    };
                ''')
                assert sel_after_ctrl_a['selectedIds'] == sorted([f'x-task-{id_paused}', f'x-task-{id_failed}']), sel_after_ctrl_a
                assert sel_after_ctrl_a['barHidden'] is False, sel_after_ctrl_a
                assert sel_after_ctrl_a['count'] == '2 selected', sel_after_ctrl_a

                # Escape outside input clears selection
                driver.execute_script('''
                    document.body.dispatchEvent(new KeyboardEvent('keydown', {
                        key: 'Escape', bubbles: true, cancelable: true,
                    }));
                ''')
                assert driver.execute_script('return document.querySelectorAll(".task.selected").length;') == 0
                assert driver.execute_script('return document.getElementById("selection-bar").hidden;') is True

                # 5. Active state filter includes downloading task
                filter_input.clear()
                driver.execute_script('''
                    document.getElementById('task-filter-input').dispatchEvent(new Event('input', { bubbles: true }));
                ''')
                driver.find_element(By.CSS_SELECTOR, '[data-state-filter="active"]').click()
                active_ids = driver.execute_script(
                    'return [...document.querySelectorAll(".task:not([hidden])")].map(el => el.id);'
                )
                assert active_ids == [f'x-task-{id_downloading}'], active_ids

                # 6. Multi-selection context menu visibility & execution
                driver.find_element(By.CSS_SELECTOR, '[data-state-filter="all"]').click()
                driver.execute_script('document.activeElement?.blur();')
                # Select paused + failed via Ctrl+A after filtering to "ubuntu"
                filter_input.send_keys('ubuntu')
                driver.execute_script('document.activeElement?.blur();')
                driver.execute_script('''
                    document.body.dispatchEvent(new KeyboardEvent('keydown', {
                        key: 'a', ctrlKey: true, bubbles: true, cancelable: true,
                    }));
                ''')
                # Spy on browser.menus.update & invoke contextmenu + onClicked inside real Firefox
                menu_check = driver.execute_script('''
                    const pausedEl = document.getElementById(arguments[0]);
                    const updates = {};
                    const origUpdate = browser.menus.update;
                    const origRefresh = browser.menus.refresh;
                    const origOverride = browser.menus.overrideContext;
                    browser.menus.update = (id, props) => { updates[id] = props.visible; return Promise.resolve(); };
                    browser.menus.refresh = () => Promise.resolve();
                    browser.menus.overrideContext = () => {};
                    try {
                        pausedEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
                    } finally {
                        browser.menus.update = origUpdate;
                        browser.menus.refresh = origRefresh;
                        browser.menus.overrideContext = origOverride;
                    }
                    return updates;
                ''', f'x-task-{id_paused}')
                assert menu_check.get('task-action-start') is True, menu_check
                assert menu_check.get('task-action-remove') is True, menu_check
                results['context_menu_updates'] = menu_check

                # 7. Dark theme renders cleanly with styled state filter chips and selection bar
                call('setTheme', 'dark')
                driver.get(panel_url)
                wait_until(
                    lambda: driver.execute_script(
                        'return document.documentElement.dataset.theme === "dark" && document.querySelectorAll(".task").length === 4;'
                    ),
                    msg='dark theme did not apply after reload',
                )
                driver.find_element(By.ID, f'x-task-{id_paused}').click()
                dark_styles = driver.execute_script('''
                    const bar = document.getElementById('selection-bar');
                    const filter = document.getElementById('task-state-filter');
                    return {
                        theme: document.documentElement.dataset.theme,
                        barHidden: bar.hidden,
                        barBg: getComputedStyle(bar).backgroundColor,
                        filterBg: getComputedStyle(filter).backgroundColor,
                    };
                ''')
                assert dark_styles['theme'] == 'dark', dark_styles
                assert dark_styles['barHidden'] is False, dark_styles
                assert dark_styles['barBg'] != 'rgb(232, 242, 255)', dark_styles
                results['dark_styles'] = dark_styles
                results['status'] = 'passed'
                if args.output:
                    args.output.write_text(json.dumps(results, indent=2), encoding='utf-8')
                print(json.dumps(results, indent=2))
            finally:
                driver.quit()
    finally:
        server.shutdown()


if __name__ == '__main__':
    main()
