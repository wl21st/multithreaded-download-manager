"""Optional live check: node build && uv run --with selenium python tests/firefox-webpage-menu-smoke.py.

Uses a temporary Firefox profile and extension copy. A background harness wraps
browser.menus.create/update/remove to record calls; the options page switches the
link menu mode and visibility through the real UI. No user profile is opened or
changed. Requires installed Firefox and geckodriver (Selenium Manager can obtain the
latter). All created files are temporary.
"""
import argparse
import json
import pathlib
import shutil
import tempfile
import time

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service

ROOT = pathlib.Path(__file__).resolve().parents[1]
HARNESS = r'''
const calls = [];
for (const op of ['create', 'update', 'remove']) {
    const original = browser.menus[op].bind(browser.menus);
    browser.menus[op] = (...args) => {
        calls.push({ op, args: JSON.parse(JSON.stringify(args)) });
        return original(...args);
    };
}
window.menuSmoke = { calls: () => JSON.stringify(calls) };
'''
TOP_LEVEL = 'link-context-menu-top-level'
PARENT = 'link-context-menu'
CHILDREN = ['link-context-menu-download', 'link-context-menu-add-paused',
            'link-context-menu-options', 'link-context-menu-separator', 'link-context-menu-open-manager']


def select_mode(select, value):
    select.parent.execute_script(
        "arguments[0].value = arguments[1]; arguments[0].dispatchEvent(new Event('change', {bubbles: true}));",
        select, value)


def wait_for(fn, message, timeout=15):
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
    with tempfile.TemporaryDirectory(prefix='mdm-firefox-webpage-menu-') as td:
        temp = pathlib.Path(td)
        extension = temp / 'extension'
        shutil.copytree(ROOT / 'dist', extension)
        (extension / 'menu-smoke.js').write_text(HARNESS)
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
            driver.get(f'moz-extension://{uuid}/panel/panel.html')
            driver.set_script_timeout(30)
            loaded = driver.execute_async_script('''
                const done = arguments[0];
                browser.runtime.getBackgroundPage().then(bg => {
                    const script = bg.document.createElement('script');
                    script.type = 'module'; script.src = bg.browser.runtime.getURL('menu-smoke.js');
                    script.onload = () => done(true); script.onerror = () => done(false);
                    bg.document.head.append(script);
                }).catch(e => done({error: String(e)}));
            ''')
            assert loaded is True, loaded

            def menu_calls():
                raw = driver.execute_async_script('''
                    const done = arguments[0];
                    browser.runtime.getBackgroundPage()
                        .then(bg => done((bg.wrappedJSObject || bg).menuSmoke.calls()), e => done({error: String(e)}));
                ''')
                assert isinstance(raw, str), raw
                return json.loads(raw)

            wait_for(lambda: menu_calls() is not None, 'background menu harness')

            driver.get(f'moz-extension://{uuid}/options/options.html')
            type_select = wait_for(
                lambda: driver.find_elements(By.CSS_SELECTOR, "select[data-key='addContextMenuToLinkType']"),
                'link menu type select')[0]
            link_checkbox = driver.find_element(By.CSS_SELECTOR, "input[data-key='addContextMenuToLink']")
            assert type_select.get_attribute('value') == 'downloadDirectly', type_select.get_attribute('value')

            def new_calls(mark):
                return menu_calls()[mark:]

            def find(calls, op, item_id):
                matches = []
                for c in calls:
                    if c['op'] != op or not c['args']:
                        continue
                    key = c['args'][0].get('id') if op == 'create' else c['args'][0]
                    if key == item_id:
                        matches.append(c)
                return matches

            mark = len(menu_calls())
            select_mode(type_select, 'submenu')
            switched = wait_for(
                lambda: (c := new_calls(mark)) and find(c, 'create', PARENT) and find(c, 'remove', TOP_LEVEL) and c,
                'submenu rebuild')
            parent_create = find(switched, 'create', PARENT)[0]['args'][0]
            child_parents = {c['args'][0].get('parentId') for c in switched
                             if c['op'] == 'create' and c['args'] and c['args'][0].get('id') in CHILDREN}
            assert child_parents == {PARENT}, child_parents
            results['to_submenu'] = {'created_parent': PARENT, 'removed_top_level': TOP_LEVEL,
                                     'children_under_parent': sorted(
                                         c['args'][0]['id'] for c in switched
                                         if c['op'] == 'create' and c['args'] and c['args'][0].get('parentId') == PARENT)}

            mark = len(menu_calls())
            select_mode(type_select, 'downloadDirectly')
            back = wait_for(
                lambda: (c := new_calls(mark)) and find(c, 'create', TOP_LEVEL) and find(c, 'remove', PARENT) and c,
                'download-directly rebuild')
            results['to_download_directly'] = {'created_top_level': TOP_LEVEL, 'removed_parent': PARENT,
                                               'removed_children': sorted(
                                                   c['args'][0] for c in back if c['op'] == 'remove'
                                                   and c['args'] and c['args'][0] in CHILDREN)}

            mark = len(menu_calls())
            driver.execute_script('arguments[0].click()', link_checkbox)
            hidden = wait_for(lambda: find(new_calls(mark), 'update', TOP_LEVEL) and new_calls(mark),
                              'top-level hide')
            assert find(hidden, 'update', TOP_LEVEL)[0]['args'][1] == {'visible': False}, hidden
            mark = len(menu_calls())
            driver.execute_script('arguments[0].click()', link_checkbox)
            shown = wait_for(lambda: find(new_calls(mark), 'update', TOP_LEVEL) and new_calls(mark),
                             'top-level show')
            assert find(shown, 'update', TOP_LEVEL)[0]['args'][1] == {'visible': True}, shown
            results['visibility'] = {'hidden': True, 'shown': True}
        finally:
            driver.quit()
    report = json.dumps(results, ensure_ascii=True, indent=2)
    print(report)
    if args.output:
        args.output.write_text(report + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
