"""Optional live check: node build && uv run --with selenium python tests/firefox-queue-limit-save-failure-smoke.py.

Uses a temporary Firefox profile and extension copy. Pins the UI locale to en-US and
makes browser.storage.local.set reject on the options page to simulate a failed save.
No user profile is opened or changed. Requires installed Firefox and geckodriver
(Selenium Manager can obtain the latter). All created files are temporary.
"""
import argparse
import json
import pathlib
import shutil
import tempfile
import time

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service

ROOT = pathlib.Path(__file__).resolve().parents[1]
MESSAGE = 'Could not save this limit. The last saved limit is still in effect.'


def wait_for(fn, message, timeout=10):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = fn()
        if value:
            return value
        time.sleep(0.05)
    raise AssertionError(f'timed out waiting for {message}')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=pathlib.Path)
    args = parser.parse_args()
    results = {}
    with tempfile.TemporaryDirectory(prefix='mdm-firefox-queue-limit-') as td:
        temp = pathlib.Path(td)
        extension = temp / 'extension'
        shutil.copytree(ROOT / 'dist', extension)
        opts = Options()
        opts.add_argument('-headless')
        opts.set_preference('intl.locale.requested', 'en-US')
        driver = webdriver.Firefox(options=opts, service=Service(service_args=['--allow-system-access']))
        try:
            results['firefox_version'] = driver.capabilities['browserVersion']
            driver.set_context('chrome')
            addon_id = driver.install_addon(str(extension), temporary=True)
            uuid = driver.execute_script(
                'return JSON.parse(Services.prefs.getStringPref("extensions.webextensions.uuids"))[arguments[0]];', addon_id)
            driver.set_context('content')
            driver.set_script_timeout(30)
            driver.get(f'moz-extension://{uuid}/options/options.html')

            def stored(key):
                return driver.execute_async_script('''
                    const [key, done] = arguments;
                    browser.storage.local.get(key).then(v => done(v[key]), e => done({error: String(e)}));
                ''', key)

            def status(element_id):
                return driver.execute_script('''
                    const el = document.getElementById(arguments[0]);
                    return {visible: !el.hidden, text: el.textContent.trim()};
                ''', element_id)

            def wait_status(element_id, visible):
                def check():
                    s = status(element_id)
                    return s if s['visible'] == visible else None
                return wait_for(check, f'{element_id} visible={visible}')

            limit_input = wait_for(
                lambda: (el := driver.find_element(By.ID, 'simultaneous-tasks-input')) and el.get_attribute('value') and el,
                'global limit to load')
            initial = limit_input.get_attribute('value')
            results['initial_input'] = initial
            results['stored_before'] = stored('simultaneousTasks')
            target = '5' if initial == '7' else '7'

            driver.execute_script('''
                window.__originalSet = browser.storage.local.set;
                browser.storage.local.set = () => Promise.reject(new Error('blocked by smoke test'));
            ''')

            limit_input.clear()
            limit_input.send_keys(target)
            limit_input.send_keys(Keys.TAB)
            global_status = wait_status('simultaneous-tasks-error', True)
            assert global_status['text'] == MESSAGE, global_status
            assert limit_input.get_attribute('value') == initial, limit_input.get_attribute('value')
            assert stored('simultaneousTasks') == results['stored_before'], 'failed save must not change storage'
            results['global'] = {'message': global_status['text'], 'input_reverted_to': initial}

            rows_before = driver.execute_script("return document.querySelectorAll('.host-limit-row').length")
            driver.find_element(By.ID, 'host-limit-host-input').send_keys('example.com')
            driver.find_element(By.ID, 'host-limit-value-input').send_keys('2')
            driver.find_element(By.ID, 'host-limit-add').click()
            host_status = wait_status('host-limits-error', True)
            assert host_status['text'] == MESSAGE, host_status
            rows_after = driver.execute_script("return document.querySelectorAll('.host-limit-row').length")
            assert rows_after == rows_before, (rows_before, rows_after)
            results['host'] = {'message': host_status['text'], 'rows_before': rows_before, 'rows_after': rows_after}

            driver.execute_script('browser.storage.local.set = window.__originalSet;')
            limit_input.clear()
            limit_input.send_keys(target)
            limit_input.send_keys(Keys.TAB)
            wait_status('simultaneous-tasks-error', False)
            wait_for(lambda: stored('simultaneousTasks') == int(target), 'valid save to persist')
            results['restored_save'] = stored('simultaneousTasks')
        finally:
            driver.quit()
    report = json.dumps(results, ensure_ascii=True, indent=2)
    print(report)
    if args.output:
        args.output.write_text(report + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
