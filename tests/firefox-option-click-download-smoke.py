"""macOS live check: npm run build && uv run --with selenium python tests/firefox-option-click-download-smoke.py."""
import http.server
import pathlib
import platform
import shutil
import tempfile
import threading
from urllib.parse import parse_qs, urlsplit

from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import WebDriverWait

ROOT = pathlib.Path(__file__).resolve().parents[1]
PAYLOAD = b'option-click download smoke test\x00' * 128
ADDED = 'Added to Download Manager'
DUPLICATE = 'Download skipped'
FAILED = 'Could not add the download'

PAGE = b'''<!doctype html><title>Option-click fixture</title>
<p><a id="file" href="/file.bin"><span>Download</span></a></p>
<p><a id="mutated-click" href="/mutated-click.bin" onclick="this.setAttribute('href', this.getAttribute('href') + '?click=1?click=1?click=1')">Mutated click</a></p>
<p><a id="mutated-submit" href="/mutated-submit.bin" onclick="this.setAttribute('href', this.getAttribute('href') + '?submit=1')">Mutated submit</a></p>
<p><a id="fail" href="/fail.bin">Fail admission</a></p>
<p><a id="page" href="/ordinary.html">Ordinary link</a></p>
<p><a id="cancelled" href="/cancelled.bin" onclick="event.preventDefault()">Cancelled by page</a></p>
<p><a id="cancelled-at-window" href="/cancelled.bin">Cancelled by a window handler</a></p>
<p><a id="fragment" href="#text">Jump to plain text</a></p>
<p><a id="empty-fragment" href="/fixture#">Jump to top</a></p>
<p><a id="unsupported" href="javascript:void(0)">Unsupported URL</a></p>
<p id="text">Plain text</p>
'''

HARNESS = '''
import { Task } from './background/task.js';
import { localSettings } from './background/settings.js';
await Task.initialization;

const create = Task.create;
Task.create = function (data, ...args) {
    if (new URL(data.url).pathname === '/fail.bin') throw new Error('Smoke test admission failure');
    return create.call(this, data, ...args);
};

window.optionClickSmoke = {
    settings(config) { return localSettings.post(config); },
    tasks() { return Task.list.map(task => ({id: task.id, ...task.data})); },
    nativeDownloads() { return browser.downloads.search({}); },
};
'''


class Handler(http.server.BaseHTTPRequestHandler):
    def do_HEAD(self):
        self.server.requests.append(('HEAD', self.path))
        self.send_error(405)

    def do_GET(self):
        self.server.requests.append(('GET', self.path))
        path = urlsplit(self.path).path
        if path == '/fixture':
            data, mime = PAGE, 'text/html'
        elif path == '/ordinary.html':
            data, mime = b'<p>Normal navigation</p>', 'text/html'
        elif path in ('/file.bin', '/fail.bin', '/cancelled.bin', '/mutated-click.bin', '/mutated-submit.bin'):
            data, mime = PAYLOAD, 'application/octet-stream'
        else:
            return self.send_error(404)

        self.send_response(200)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_):
        pass


def verify(driver, extension, destination, server, driver_log):
    wait = WebDriverWait(driver, 12)
    base = f'http://127.0.0.1:{server.server_port}'
    fixture = base + '/fixture'
    addon = driver.install_addon(str(extension), temporary=True)
    with driver.context('chrome'):
        uuid = driver.execute_script('''
            return JSON.parse(Services.prefs.getStringPref('extensions.webextensions.uuids'))[arguments[0]];
        ''', addon)
    driver.get(f'moz-extension://{uuid}/options/options.html')
    options_tab = driver.current_window_handle
    normalize_checkbox = wait.until(lambda d: d.find_element(By.CSS_SELECTOR, '[data-key="normalizeRepeatedQueryUrls"]'))
    wait.until(lambda _: normalize_checkbox.is_selected())
    for enabled in (False, True):
        normalize_checkbox.click()
        wait.until(lambda d: d.execute_async_script('''
            const done = arguments[0];
            browser.storage.local.get('normalizeRepeatedQueryUrls').then(value => done(value.normalizeRepeatedQueryUrls));
        ''') is enabled)
    driver.find_element(By.CSS_SELECTOR, 'x-tab:has([data-i18n="interface"])').click()
    plain_checkbox = wait.until(lambda d: d.find_element(By.CSS_SELECTOR, '[data-key="plainClickDownload"]'))
    plain_filename_select = wait.until(lambda d: d.find_element(By.CSS_SELECTOR, 'select[data-key="plainClickFilenameMode"]'))
    checkbox = wait.until(lambda d: d.find_element(By.CSS_SELECTOR, '[data-key="optionClickDownload"]'))
    wait.until(lambda _: checkbox.is_displayed() and plain_checkbox.is_displayed())
    assert not plain_checkbox.is_selected()
    assert plain_filename_select.get_attribute('value') == 'titlePrefix'
    assert plain_filename_select.accessible_name == 'Silent download filename preset'
    assert not checkbox.is_selected()
    assert 'Save Link' in driver.find_element(By.ID, 'option-click-download-note').text

    loaded = driver.execute_async_script('''
        const done = arguments[0];
        browser.runtime.getBackgroundPage().then(bg => {
            const script = bg.document.createElement('script');
            script.type = 'module';
            script.src = bg.browser.runtime.getURL('option-click-smoke.js');
            script.onload = () => done(true);
            script.onerror = () => done(false);
            bg.document.head.append(script);
        });
    ''')
    assert loaded is True

    def call(method, *args):
        result = driver.execute_async_script('''
            const [method, args, done] = arguments;
            browser.runtime.getBackgroundPage()
                .then(bg => (bg.wrappedJSObject || bg).optionClickSmoke[method](...args))
                .then(value => done({value}), error => done({error: String(error)}));
        ''', method, list(args))
        assert 'error' not in result, result
        return result.get('value')

    call('settings', {
        'destinationMode': 'explicitFolder',
        'destinationPath': str(destination),
        'filenameTemplate': '*name*',
        'maxThreads': 1,
        'monitorDownload': False,
    })

    def click(selector, *keys):
        actions = ActionChains(driver)
        for key in keys:
            actions.key_down(key)
        actions.click(driver.find_element(By.CSS_SELECTOR, selector))
        for key in reversed(keys):
            actions.key_up(key)
        actions.perform()

    def set_setting(key, target_checkbox, enabled):
        driver.switch_to.window(options_tab)
        assert target_checkbox.is_selected() != enabled
        target_checkbox.click()
        wait.until(lambda d: d.execute_async_script('''
            const [key, done] = arguments;
            browser.storage.local.get(key).then(value => done(value[key]));
        ''', key) is enabled)
        driver.switch_to.window(page_tab)

    def feedback():
        return driver.execute_script("return document.querySelector('[data-mdm-download-status]')?.textContent")

    def expect_feedback(expected):
        wait.until(lambda _: (feedback() or '').split('\n')[0] == expected, message=f'Expected status: {expected}')

    def expect_options(selector, link_url):
        existing_windows = set(driver.window_handles)
        click(selector, Keys.ALT)
        assert feedback() is None
        new_windows = wait.until(lambda d: set(d.window_handles) - existing_windows)
        assert len(new_windows) == 1
        driver.switch_to.window(new_windows.pop())
        wait.until(lambda d: urlsplit(d.current_url).path == '/dialog/edit.html')
        assert parse_qs(urlsplit(driver.current_url).query)['url'] == [link_url]
        driver.close()
        driver.switch_to.window(page_tab)

    driver.switch_to.new_window('tab')
    page_tab = driver.current_window_handle
    driver.get(fixture)
    click('#file span', Keys.ALT)
    assert feedback() is None
    assert not any(path == '/file.bin' for _, path in server.requests), server.requests
    assert driver.current_url == fixture

    set_setting('plainClickDownload', plain_checkbox, True)
    set_setting('optionClickDownload', checkbox, True)
    driver.refresh()
    with driver.context('chrome'):
        driver.execute_script("Services.prefs.setBoolPref('browser.altClickSave', true)")

    click('#file span')
    expect_feedback(ADDED)
    assert driver.current_url == fixture
    assert len(driver.window_handles) == 2
    published = destination / 'Option-click fixture - file.bin'
    wait.until(lambda _: published.is_file())
    assert published.read_bytes() == PAYLOAD

    click('#file span')
    expect_feedback(DUPLICATE)
    assert [request for request in server.requests if request[1] == '/file.bin'] == [('GET', '/file.bin')]

    # Verify click-mutated links restore DOM href, log a warning, and deduplicate repeat clicks.
    for selector, raw_href, suffix in [
        ('#mutated-click', '/mutated-click.bin', '?click=1?click=1?click=1'),
        ('#mutated-submit', '/mutated-submit.bin', '?submit=1'),
    ]:
        click(selector)
        expect_feedback(ADDED)
        assert driver.execute_script(
            "return document.querySelector(arguments[0]).getAttribute('href')", selector
        ) == raw_href
        expected_path = raw_href + suffix
        wait.until(lambda _: any(p == expected_path for _, p in server.requests))
        click(selector)
        expect_feedback(DUPLICATE)
        assert driver.execute_script(
            "return document.querySelector(arguments[0]).getAttribute('href')", selector
        ) == raw_href
        assert [r for r in server.requests if urlsplit(r[1]).path == raw_href] == [('GET', expected_path)]
    wait.until(
        lambda _: driver_log.read_text(encoding='utf-8', errors='replace').count(
            'Restored click-mutated link href'
        ) >= 2
    )

    click('#fail')
    expect_feedback(FAILED)
    assert not any(path == '/fail.bin' for _, path in server.requests), server.requests
    wait.until(lambda _: feedback() is None)

    expect_options('#file span', base + '/file.bin')
    expect_options('#fragment', fixture + '#text')
    expect_options('#empty-fragment', fixture + '#')
    assert driver.current_url == fixture

    with driver.context('chrome'):
        driver.execute_script("Services.prefs.setBoolPref('browser.altClickSave', false)")
    for selector in ['#cancelled', '#unsupported', '#text']:
        click(selector)
        click(selector, Keys.ALT)
        assert feedback() is None

    # Register after the content script to exercise a later window bubble listener.
    driver.execute_script("""
        window.cancelledClickStates = [];
        window.addEventListener('click', event => {
            if (event.target.id !== 'cancelled-at-window') return;
            window.cancelledClickStates.push(event.defaultPrevented);
            event.preventDefault();
        });
    """)
    click('#cancelled-at-window')
    click('#cancelled-at-window', Keys.ALT)
    assert driver.execute_script('return window.cancelledClickStates') == [False, False]
    assert len(driver.window_handles) == 2
    assert feedback() is None
    assert not any(path == '/cancelled.bin' for _, path in server.requests), server.requests

    fixture_requests = server.requests.count(('GET', '/fixture'))
    click('#fragment')
    wait.until(lambda d: d.current_url == fixture + '#text')
    click('#empty-fragment')
    wait.until(lambda d: d.current_url == fixture + '#')
    assert server.requests.count(('GET', '/fixture')) == fixture_requests
    assert feedback() is None
    driver.back()
    driver.back()
    wait.until(lambda d: d.current_url == fixture)

    driver.execute_script('''
        document.querySelector('#file span').dispatchEvent(new MouseEvent('click', {
            altKey: true, button: 0, bubbles: true, cancelable: true, detail: 1,
        }));
    ''')
    if driver.current_url != fixture:
        driver.back()
    assert feedback() is None

    click('#page', Keys.META, Keys.ALT)
    wait.until(lambda d: len(d.window_handles) == 3)
    assert feedback() is None
    extra_tab = next(h for h in driver.window_handles if h not in (page_tab, options_tab))
    driver.switch_to.window(extra_tab)
    wait.until(lambda d: d.current_url == base + '/ordinary.html')
    driver.close()
    driver.switch_to.window(page_tab)

    set_setting('optionClickDownload', checkbox, False)
    driver.execute_script('''
        window.addEventListener('click', event => {
            // Sample after dispatch so the extension's window listener has already run.
            setTimeout(() => { window.shortcutPreventedClick = event.defaultPrevented; }, 0);
        }, {once: true});
    ''')
    click('#file span', Keys.ALT)
    wait.until(lambda d: d.execute_script("return typeof window.shortcutPreventedClick === 'boolean'"))
    assert driver.execute_script('return window.shortcutPreventedClick') is False
    assert len(driver.window_handles) == 2
    assert feedback() is None

    set_setting('plainClickDownload', plain_checkbox, False)
    click('#page')
    wait.until(lambda d: d.current_url == base + '/ordinary.html')

    driver.switch_to.window(options_tab)
    tasks = call('tasks')
    assert len(tasks) == 3 and all(task['state'] == 'completed' for task in tasks), tasks
    assert {urlsplit(task['url']).path + ('?' + urlsplit(task['url']).query if urlsplit(task['url']).query else '') for task in tasks} == {
        '/file.bin',
        '/mutated-click.bin?click=1?click=1?click=1',
        '/mutated-submit.bin?submit=1',
    }, tasks
    assert all(task['referrer'] == fixture and task['tabTitle'] == 'Option-click fixture' for task in tasks), tasks
    assert not call('nativeDownloads'), 'Firefox Save Link unexpectedly created a native download'
    print(f"Firefox {driver.capabilities['browserVersion']}: Option-click smoke checks passed")


def main():
    if platform.system() != 'Darwin':
        raise SystemExit('This smoke check requires macOS Firefox and its installed native helper.')

    with tempfile.TemporaryDirectory(prefix='mdm-firefox-option-click-') as directory:
        root = pathlib.Path(directory)
        extension = root / 'extension'
        shutil.copytree(ROOT / 'dist', extension)
        (extension / 'option-click-smoke.js').write_text(HARNESS, encoding='utf-8')
        destination = root / 'downloads'
        destination.mkdir()

        options = Options()
        options.add_argument('-headless')
        options.set_preference('intl.locale.requested', 'en-US')
        options.set_preference('browser.download.folderList', 2)
        options.set_preference('browser.download.dir', str(destination))
        options.set_preference('browser.download.useDownloadDir', True)
        options.set_preference('browser.download.alwaysOpenPanel', False)
        options.set_preference('devtools.console.stdout.content', True)
        driver_log = root / 'geckodriver.log'
        driver_path = next(pathlib.Path.home().glob('.cache/selenium/geckodriver/mac-*/**/geckodriver'), None)
        service = Service(executable_path=str(driver_path) if driver_path else None,
                          service_args=['--allow-system-access'],
                          log_output=str(driver_log))

        with http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
            server.requests = []
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                with webdriver.Firefox(options=options, service=service) as driver:
                    verify(driver, extension, destination, server, driver_log)
            finally:
                server.shutdown()


if __name__ == '__main__':
    main()
