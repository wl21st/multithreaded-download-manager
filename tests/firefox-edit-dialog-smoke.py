"""Real Firefox integration check for dialog/edit.html (Task 3.2).

Run: node build && uv run --with selenium python tests/firefox-edit-dialog-smoke.py
"""
import argparse
import http.server
import json
import pathlib
import shutil
import tempfile
import threading
import time
from urllib.parse import urlencode

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import Select

ROOT = pathlib.Path(__file__).resolve().parents[1]
PAYLOAD = b'edit-dialog-smoke-payload-' * 64
HARNESS = r'''
import { Task } from './background/task.js';
import { MultithreadedTask } from './background/multithreaded-task.js';
import { TaskData } from './common/task-data.js';
import { localSettings } from './background/settings.js';
await MultithreadedTask.initialization;
await localSettings.post({
    keepCompletedTasksContent: false,
    saveFileTo: 'downloadFolder',
    showNotificationOnAllCompleted: false,
    playSoundOnAllCompleted: false,
    simultaneousTasks: 10,
});
window.editSmoke = {
    listTasks() {
        return Task.list.map(t => ({ id: t.id, data: { ...t.data } }));
    },
    async createPaused(url, filenameTemplate, tabTitle) {
        const task = await Task.create({
            ...TaskData.default(),
            state: 'paused',
            url,
            filenameTemplate,
            ...(tabTitle ? { tabTitle } : {}),
            maxThreads: 1,
            minChunkSize: 1,
            maxRetries: 0,
        });
        return task.id;
    },
    async createCompleted(url, filenameTemplate) {
        const task = await Task.create({
            ...TaskData.default(),
            state: 'paused',
            url,
            filenameTemplate,
            maxThreads: 1,
            minChunkSize: 1,
            maxRetries: 0,
        });
        await task.start();
        return task.id;
    },
    async setTheme(theme) {
        await localSettings.post({ theme });
    },
    getData(id) {
        const task = Task.get(id);
        return task ? { ...task.data } : null;
    },
};
'''


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Length', str(len(PAYLOAD)))
        self.send_header('Content-Type', 'application/octet-stream')
        self.send_header('Accept-Ranges', 'none')
        if 'cd-report' in self.path:
            self.send_header('Content-Disposition', 'attachment; filename="download.zip"')
        self.end_headers()
        self.wfile.write(PAYLOAD)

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

    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base_http = f'http://127.0.0.1:{server.server_port}'
    results = {}

    try:
        with tempfile.TemporaryDirectory(prefix='mdm-firefox-edit-') as td:
            temp = pathlib.Path(td)
            extension = temp / 'extension'
            shutil.copytree(ROOT / 'dist', extension)
            (extension / 'edit-smoke.js').write_text(HARNESS, encoding='utf-8')
            downloads = temp / 'downloads'
            downloads.mkdir()

            opts = Options()
            opts.add_argument('-headless')
            opts.set_preference('browser.download.dir', str(downloads))
            opts.set_preference('browser.download.folderList', 2)
            opts.set_preference('browser.download.useDownloadDir', True)
            opts.set_preference('browser.download.alwaysOpenPanel', False)

            driver = webdriver.Firefox(options=opts, service=Service(service_args=['--allow-system-access']))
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
                edit_base = f'moz-extension://{uuid}/dialog/edit.html'
                driver.get(panel_url)
                panel_handle = driver.current_window_handle

                loaded = driver.execute_async_script('''
                    const done = arguments[0];
                    browser.runtime.getBackgroundPage().then(bg => {
                        const script = bg.document.createElement('script');
                        script.type = 'module';
                        script.src = bg.browser.runtime.getURL('edit-smoke.js');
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
                        done(Boolean(w.editSmoke));
                    });
                '''), msg='editSmoke did not initialize')

                def call(method, *values):
                    res = driver.execute_async_script('''
                        const [method, values, done] = arguments;
                        browser.runtime.getBackgroundPage()
                            .then(bg => (bg.wrappedJSObject || bg).editSmoke[method](...values))
                            .then(value => done({ value }), error => done({ error: String(error) }));
                    ''', method, list(values))
                    assert 'error' not in res, res
                    return res['value']

                def open_edit_tab(params):
                    driver.switch_to.window(panel_handle)
                    driver.switch_to.new_window('tab')
                    url = f'{edit_base}?{urlencode(params)}'
                    driver.get(url)
                    wait_until(
                        lambda: driver.execute_script(
                            'return Boolean(document.querySelector(".task-form") && document.querySelector(".submit"));'
                        ),
                        msg=f'edit.html failed to mount for {url}',
                    )
                    return driver.current_window_handle

                # 1. Context menu "Download with options": Enter immediately after open submits Top 1 suggestion
                tab1 = open_edit_tab({
                    'url': f'{base_http}/download?id=1',
                    'tabTitle': 'Release Notes',
                })
                state1 = driver.execute_script('''
                    const form = document.querySelector('.task-form');
                    const submit = document.querySelector('.submit');
                    const style = getComputedStyle(submit);
                    const sug = document.querySelector('.filename-suggestion-select');
                    const preset = document.querySelector('.filename-preset-select');
                    const input = document.querySelector('[data-key="filenameTemplate"]');
                    return {
                        submitFocused: document.activeElement === submit,
                        submitBg: style.backgroundColor,
                        submitColor: style.color,
                        suggestionHidden: document.querySelector('.filename-suggestions-label').hidden,
                        suggestionCount: sug.options.length - 1,
                        suggestionValue: sug.value,
                        presetValue: preset.value,
                        inputValue: input.value,
                        submitText: submit.innerText.trim(),
                    };
                ''')
                assert state1['submitFocused'] is True, state1
                assert state1['submitBg'] == 'rgb(0, 96, 223)', state1
                assert state1['submitColor'] == 'rgb(255, 255, 255)', state1
                assert state1['suggestionHidden'] is False, state1
                assert 1 <= state1['suggestionCount'] <= 5, state1
                assert state1['inputValue'] == '%title - *name*', state1
                assert state1['presetValue'] == 'titlePrefix', state1

                driver.find_element(By.TAG_NAME, 'body').send_keys(Keys.ENTER)
                wait_until(lambda: tab1 not in driver.window_handles, msg='edit.html tab did not close after body Enter')
                driver.switch_to.window(panel_handle)
                tasks1 = wait_until(lambda: [t for t in call('listTasks') if t['data']['url'].endswith('/download?id=1')],
                                    msg='task 1 not created')
                assert tasks1[0]['data']['filenameTemplate'] == '%title - *name*', tasks1
                assert tasks1[0]['data']['tabTitle'] == 'Release Notes', tasks1
                results['context_menu_enter_default'] = state1

                # 2. Override via Top 5 suggestion <select>, then press Enter while <select> is focused
                tab2 = open_edit_tab({
                    'url': f'{base_http}/download?id=2',
                    'tabTitle': 'Release Notes',
                })
                sug_el = driver.find_element(By.CSS_SELECTOR, '.filename-suggestion-select')
                Select(sug_el).select_by_value('%title/*name*')
                assert driver.execute_script(
                    'return [document.querySelector("[data-key=filenameTemplate]").value, document.querySelector(".filename-preset-select").value, localStorage.getItem("filenamePreset./dialog/edit.html")];'
                ) == ['%title/*name*', 'titleFolder', 'titleFolder']
                driver.execute_script('document.querySelector(".filename-suggestion-select").focus();')
                sug_el.send_keys(Keys.ENTER)
                wait_until(lambda: tab2 not in driver.window_handles, msg='edit.html tab did not close after <select> Enter')
                driver.switch_to.window(panel_handle)
                tasks2 = wait_until(lambda: [t for t in call('listTasks') if t['data']['url'].endswith('/download?id=2')],
                                    msg='task 2 not created')
                assert tasks2[0]['data']['filenameTemplate'] == '%title/*name*', tasks2

                # Verify next open still defaults to highest-scoring Top 5 (*name*) for descriptive filename + boilerplate title
                tab2b = open_edit_tab({
                    'url': f'{base_http}/ubuntu-24.04.1-desktop-amd64.iso',
                    'tabTitle': 'Index of /24.04',
                })
                assert driver.execute_script(
                    'return [document.querySelector("[data-key=filenameTemplate]").value, document.querySelector(".filename-preset-select").value];'
                ) == ['*name*', 'default']
                driver.close()
                driver.switch_to.window(panel_handle)
                results['select_override_and_highest_default'] = True

                # 3. Monitor "Ask for options" prompt with substituteFilename + prefilled opaque filenameTemplate
                tab3 = open_edit_tab({
                    'portName': 'monitor-smoke',
                    'url': f'{base_http}/cd-report?id=3',
                    'tabTitle': 'Release Notes',
                    'substituteFilename': 'download.zip',
                    'filenameTemplate': 'download.zip',
                })
                state3 = driver.execute_script('''
                    return {
                        inputValue: document.querySelector('[data-key="filenameTemplate"]').value,
                        origHidden: document.querySelector('.original-filename-label').hidden,
                        origText: document.querySelector('.original-filename').textContent,
                        hasMonitorClass: document.querySelector('.task-form').classList.contains('monitor'),
                    };
                ''')
                assert state3 == {
                    'inputValue': '%title - *name*',
                    'origHidden': False,
                    'origText': 'download.zip',
                    'hasMonitorClass': True,
                }, state3
                driver.find_element(By.TAG_NAME, 'body').send_keys(Keys.ENTER)
                wait_until(lambda: tab3 not in driver.window_handles, msg='monitor edit.html tab did not close on Enter')
                driver.switch_to.window(panel_handle)
                tasks3 = wait_until(lambda: [t for t in call('listTasks') if t['data']['url'].endswith('/cd-report?id=3')],
                                    msg='task 3 not created')
                assert tasks3[0]['data']['filenameTemplate'] == '%title - *name*', tasks3
                results['monitor_prompt'] = state3

                # 4. Panel "Edit": editable existing task preserves template and updates via Enter on <select>
                paused_id = call('createPaused', f'{base_http}/paused-item.bin', 'kept-custom.zip', 'Release Notes')
                tab4 = open_edit_tab({'id': str(paused_id)})
                wait_until(lambda: driver.execute_script(
                    'return document.querySelector("[data-key=filenameTemplate]").value === "kept-custom.zip";'
                ), msg='existing task filenameTemplate not loaded')
                preset_el = driver.find_element(By.CSS_SELECTOR, '.filename-preset-select')
                Select(preset_el).select_by_value('hostFolder')
                driver.execute_script('document.querySelector(".filename-preset-select").focus();')
                preset_el.send_keys(Keys.ENTER)
                wait_until(lambda: tab4 not in driver.window_handles, msg='editable task dialog did not close on Enter')
                driver.switch_to.window(panel_handle)
                wait_until(lambda: call('getData', paused_id)['filenameTemplate'] == '*host*/*name*',
                           msg='editable task did not update filenameTemplate')
                results['panel_edit_editable'] = True

                # 5. Panel "Edit": completed task is .readonly, hides .submit, disables selects, and ignores Enter
                completed_id = call('createCompleted', f'{base_http}/done-file.bin', 'done-file.bin')
                tab5 = open_edit_tab({'id': str(completed_id)})
                ro_state = wait_until(lambda: driver.execute_script('''
                    const form = document.querySelector('.task-form');
                    if (!form.classList.contains('readonly')) return null;
                    const submit = document.querySelector('.submit');
                    const selects = [...document.querySelectorAll('.filename-template-tools select, .filename-suggestion-select')];
                    return {
                        readonly: true,
                        submitDisplay: getComputedStyle(submit).display,
                        allSelectsDisabled: selects.length >= 3 && selects.every(s => s.disabled),
                    };
                '''), msg='completed task did not enter readonly mode')
                assert ro_state['submitDisplay'] == 'none', ro_state
                assert ro_state['allSelectsDisabled'] is True, ro_state
                driver.find_element(By.TAG_NAME, 'body').send_keys(Keys.ENTER)
                time.sleep(0.15)
                assert tab5 in driver.window_handles, 'readonly dialog should not submit on Enter'
                driver.close()
                driver.switch_to.window(panel_handle)
                results['panel_edit_readonly'] = ro_state

                # 6. Dark theme primary button check
                call('setTheme', 'dark')
                tab6 = open_edit_tab({'url': f'{base_http}/dark.zip', 'tabTitle': 'Dark Theme Check'})
                dark_state = wait_until(lambda: driver.execute_script('''
                    if (document.documentElement.dataset.theme !== 'dark') return null;
                    const s = getComputedStyle(document.querySelector('.submit'));
                    return { theme: document.documentElement.dataset.theme, bg: s.backgroundColor, color: s.color };
                '''), msg='dark theme did not apply')
                assert dark_state['bg'] == 'rgb(0, 96, 223)', dark_state
                assert dark_state['color'] == 'rgb(255, 255, 255)', dark_state
                driver.close()
                driver.switch_to.window(panel_handle)
                results['dark_theme'] = dark_state
            finally:
                driver.quit()
    finally:
        server.shutdown()
        server.server_close()

    report = json.dumps(results, indent=2)
    print(report)
    if args.output:
        args.output.write_text(report + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
