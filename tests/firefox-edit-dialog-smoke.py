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
from selenium.webdriver.common.action_chains import ActionChains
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
    showAddPaused: true,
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
    async setURLDecoding(enabled) {
        await localSettings.post({ legacyFilenameDetectURLEncoded: enabled });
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
                            'const f = document.querySelector(".task-form"); return Boolean(f && document.querySelector(".submit") && !f.classList.contains("initializing"));'
                        ),
                        msg=f'edit.html failed to mount for {url}',
                    )
                    return driver.current_window_handle

                def suggestion(template):
                    return driver.execute_script('''
                        const select = document.querySelector('.filename-suggestion-select');
                        return [...select.options].find(option => option.value === arguments[0])?.textContent;
                    ''', template)

                def replace_url(url):
                    driver.execute_script('''
                        const input = document.querySelector('[data-key="url"]');
                        input.value = arguments[0];
                        input.dispatchEvent(new Event('input', { bubbles: true }));
                    ''', url)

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

                # A paused task must use the captured name before it makes any request.
                opaque_url = f'{base_http}/opaque-endpoint'
                captured_name = 'Annual_Budget_Summary.xlsx'
                driver.execute_script('localStorage.removeItem("filenamePreset./dialog/edit.html");')
                tab3b = open_edit_tab({
                    'portName': 'monitor-paused',
                    'url': opaque_url,
                    'submittedUrl': f'{base_http}/original-request',
                    'substituteFilename': captured_name,
                    'filenameTemplate': captured_name,
                })
                wait_until(lambda: suggestion('*name*') == captured_name,
                           msg='captured filename missing from *name* preview')
                Select(driver.find_element(By.CSS_SELECTOR, '.filename-suggestion-select')).select_by_value('*name*')
                wait_until(lambda: driver.find_element(By.CSS_SELECTOR, '.add-paused').is_displayed())
                driver.find_element(By.CSS_SELECTOR, '.add-paused').click()
                wait_until(lambda: tab3b not in driver.window_handles)
                driver.switch_to.window(panel_handle)
                monitored = next(t for t in call('listTasks') if t['data']['url'] == opaque_url)
                assert monitored['data']['filename'] == captured_name, monitored
                assert monitored['data']['substituteFilename'] == captured_name, monitored
                assert monitored['data']['submittedUrl'].endswith('/original-request'), monitored
                assert monitored['data']['state'] == 'paused', monitored

                # Replacing the URL drops captured data and refreshes the filename preview.
                replacement_url = f'{base_http}/Different-Project-Plan.pdf'
                tab3c = open_edit_tab({'id': str(monitored['id'])})
                wait_until(lambda: suggestion('*name*') == captured_name)
                replace_url(replacement_url)
                assert suggestion('*name*') == 'Different-Project-Plan.pdf'
                driver.find_element(By.CSS_SELECTOR, '.submit').click()
                wait_until(lambda: tab3c not in driver.window_handles)
                driver.switch_to.window(panel_handle)
                edited = call('getData', monitored['id'])
                assert edited['filename'] == 'Different-Project-Plan.pdf', edited
                assert edited.get('substituteFilename') is None, edited
                assert edited['submittedUrl'] == replacement_url, edited

                tab3d = open_edit_tab({
                    'portName': 'monitor-replaced',
                    'url': opaque_url,
                    'submittedUrl': f'{base_http}/original-request',
                    'substituteFilename': captured_name,
                    'filenameTemplate': captured_name,
                })
                Select(driver.find_element(By.CSS_SELECTOR, '.filename-suggestion-select')).select_by_value('*name*')
                new_url = f'{base_http}/Revised-Annual-Budget.pdf'
                replace_url(new_url)
                assert suggestion('*name*') == 'Revised-Annual-Budget.pdf'
                wait_until(lambda: driver.find_element(By.CSS_SELECTOR, '.add-paused').is_displayed())
                driver.find_element(By.CSS_SELECTOR, '.add-paused').click()
                wait_until(lambda: tab3d not in driver.window_handles)
                driver.switch_to.window(panel_handle)
                created = next(t['data'] for t in call('listTasks') if t['data']['url'] == new_url)
                assert created['filename'] == 'Revised-Annual-Budget.pdf', created
                assert created.get('substituteFilename') is None, created
                assert created['submittedUrl'] == new_url, created
                results['monitored_filename_and_edited_url'] = True

                # 4. Panel "Edit": editable existing task preserves template and updates via Enter on <select>
                paused_id = call('createPaused', f'{base_http}/paused-item.bin', 'kept-custom.zip', 'Release Notes')
                driver.execute_script('localStorage.setItem("filenamePreset./dialog/edit.html", "dateFolder");')
                tab4 = open_edit_tab({'id': str(paused_id)})
                wait_until(lambda: driver.execute_script(
                    'return document.querySelector("[data-key=filenameTemplate]").value === "kept-custom.zip";'
                ), msg='existing task filenameTemplate not loaded')
                assert suggestion('*host*/*name*').endswith('/paused-item.bin')
                driver.find_element(By.CSS_SELECTOR, '.cancel').click()
                wait_until(lambda: tab4 not in driver.window_handles)
                driver.switch_to.window(panel_handle)
                assert driver.execute_script(
                    'return localStorage.getItem("filenamePreset./dialog/edit.html");'
                ) == 'dateFolder'
                tab4 = open_edit_tab({'id': str(paused_id)})
                host_preview = wait_until(lambda: suggestion('*host*/*name*'))
                preset_el = driver.find_element(By.CSS_SELECTOR, '.filename-preset-select')
                Select(preset_el).select_by_value('hostFolder')
                driver.execute_script('document.querySelector(".filename-preset-select").focus();')
                preset_el.send_keys(Keys.ENTER)
                wait_until(lambda: tab4 not in driver.window_handles, msg='editable task dialog did not close on Enter')
                driver.switch_to.window(panel_handle)
                wait_until(lambda: call('getData', paused_id)['filenameTemplate'] == '*host*/*name*',
                           msg='editable task did not update filenameTemplate')
                assert call('getData', paused_id)['filename'] == host_preview
                results['panel_edit_editable'] = True

                # The preview and submitted task must honor the same decoding setting.
                call('setURLDecoding', False)
                encoded_url = f'{base_http}/Annual%20Budget%20Summary.pdf'
                tab4b = open_edit_tab({'url': encoded_url})
                wait_until(lambda: suggestion('*name*') == 'Annual_20Budget_20Summary.pdf')
                Select(driver.find_element(By.CSS_SELECTOR, '.filename-suggestion-select')).select_by_value('*name*')
                driver.find_element(By.CSS_SELECTOR, '.submit').click()
                wait_until(lambda: tab4b not in driver.window_handles)
                driver.switch_to.window(panel_handle)
                encoded = next(t['data'] for t in call('listTasks') if t['data']['url'] == encoded_url)
                assert encoded['filename'] == 'Annual_20Budget_20Summary.pdf', encoded
                call('setURLDecoding', True)
                results['url_decoding_disabled'] = True

                # 5. Panel "Edit": completed task is .readonly, hides .submit, disables selects, and ignores Enter
                completed_id = call('createCompleted', f'{base_http}/done-file.bin', 'done-file.bin')
                wait_until(lambda: call('getData', completed_id)['state'] == 'completed',
                           msg='completed task did not finish before opening edit dialog')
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

                def set_custom_css(css):
                    saved = driver.execute_async_script('''
                        const [css, done] = arguments;
                        browser.runtime.sendMessage({
                            remoteProxyId: 'BackgroundRemote', name: 'setCustomCSS', args: [css],
                        }).then(() => done(true), error => done(String(error)));
                    ''', css)
                    assert saved is True, saved

                # Enable dark mode with only custom CSS cached before reconciliation.
                set_custom_css('body { color: rgb(1, 2, 3); }')
                driver.execute_script('localStorage.removeItem("themeCache");')
                driver.refresh()
                wait_until(lambda: driver.execute_script('''
                    const theme = document.getElementById('theme-stylesheet');
                    const custom = document.getElementById('custom-css-style');
                    return theme?.sheet && custom && theme.nextElementSibling === custom &&
                        getComputedStyle(document.body).color === 'rgb(1, 2, 3)';
                '''), msg='custom CSS did not override the reconciled dark theme')
                set_custom_css('')
                driver.refresh()
                results['custom_css_cascade'] = True

                # 7. In-panel Edit modal check (opens directly in panel.html without new window)
                panel_edit_id = call('createPaused', f'{base_http}/in-panel.zip', '*name*', 'In Panel')
                driver.switch_to.window(panel_handle)
                handles_before = list(driver.window_handles)
                task_row = wait_until(lambda: driver.find_element(By.ID, f'x-task-{panel_edit_id}'), msg='panel task row missing')
                task_row.find_element(By.CSS_SELECTOR, '.task-action[data-action="edit"]').click()
                modal_state = wait_until(lambda: driver.execute_script('''
                    const modal = document.getElementById('edit-task-modal');
                    if (!modal || modal.hidden) return null;
                    const input = modal.querySelector('[data-key="filenameTemplate"]');
                    const submit = modal.querySelector('.submit');
                    return {
                        modalVisible: !modal.hidden,
                        url: modal.querySelector('[data-key="url"]').value,
                        filenameTemplate: input.value,
                        submitFocused: document.activeElement === submit,
                    };
                '''), msg='in-panel edit modal did not open')
                assert list(driver.window_handles) == handles_before, 'in-panel edit should not open a popup window'
                assert modal_state['submitFocused'] is True, modal_state
                wait_until(lambda: driver.execute_script('''
                    const style = getComputedStyle(document.querySelector('#edit-task-modal .modal-dialog'));
                    return style.backgroundColor === 'rgb(66, 65, 77)' && style.color === 'rgb(243, 243, 243)';
                '''), msg='dark theme did not style the Edit modal')

                driver.execute_script('document.getElementById("edit-task-modal-close").focus();')
                ActionChains(driver).key_down(Keys.SHIFT).send_keys(Keys.TAB).key_up(Keys.SHIFT).perform()
                assert driver.execute_script('''
                    const active = document.activeElement;
                    return active.id !== 'edit-task-modal-close' &&
                        document.getElementById('edit-task-modal').contains(active);
                '''), 'Shift+Tab left the Edit modal'
                ActionChains(driver).send_keys(Keys.TAB).perform()
                assert driver.execute_script('return document.activeElement.id === "edit-task-modal-close";')
                results['modal_keyboard_focus'] = True

                url_field = driver.find_element(By.CSS_SELECTOR, '#edit-task-modal [data-key="url"]')
                assert driver.execute_script('''
                    return arguments[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
                ''', url_field), 'panel canceled the Edit field context menu'
                url_field.click()
                driver.execute_script('arguments[0].select();', url_field)
                ActionChains(driver).context_click(url_field).perform()
                driver.set_context('chrome')
                try:
                    wait_until(lambda: driver.execute_script('''
                        const menu = document.getElementById('contentAreaContextMenu');
                        return menu?.state === 'open' && ['context-cut', 'context-copy', 'context-paste'].every(
                            id => document.getElementById(id)?.hidden === false,
                        );
                    '''), msg='Firefox did not open the native text field context menu')
                    driver.execute_script('document.getElementById("contentAreaContextMenu").hidePopup();')
                finally:
                    driver.set_context('content')
                results['modal_native_context_menu'] = True

                driver.execute_script('''
                    const modal = document.getElementById('edit-task-modal');
                    const input = modal.querySelector('[data-key="filenameTemplate"]');
                    input.value = 'edited-in-panel.zip';
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                ''')
                driver.find_element(By.CSS_SELECTOR, '#edit-task-modal .submit').click()
                wait_until(lambda: driver.execute_script('return document.getElementById("edit-task-modal").hidden === true;'),
                           msg='in-panel edit modal did not close after submit')
                wait_until(lambda: call('getData', panel_edit_id)['filename'] == 'edited-in-panel.zip',
                           msg='in-panel edit did not update task filename')
                results['in_panel_edit_modal'] = modal_state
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
