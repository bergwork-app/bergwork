import test from 'node:test';
import { createI18n } from '../../../../packages/web-kit/src/i18n.js';
import de from '../../../../packages/pdf-editor/src/pdf-editor/i18n/de.js';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

function links(language, invoke, desktop = false) {
  const source = readFileSync(new URL('../../web/src/desktopWindow.ts', import.meta.url), 'utf8');
  const body = stripTypeScriptTypes(source.slice(source.indexOf('interface TauriWindow')).replaceAll('export ', ''));
  const browser = [], messages = [];
  const open = Function('desktopTauri', 'androidApp', 'globalThis', 'navigator', 'window', 'location', 'showToast',
    body + '\nreturn openExternal;')(desktop ? { core: { invoke } } : undefined, !desktop, desktop ? {} : { __TAURI__: { core: { invoke } } }, { language },
      { open: url => browser.push(url) }, { set href(url) { browser.push(url); } }, text => messages.push(text));
  return { open, browser, messages };
}

for (const desktop of [false, true]) {
  const app = desktop ? 'the desktop app' : 'Android';
  test(`${app} sends legal, report and mail links to the system once, without navigating the editor`, async () => {
    const sent = [];
    const { open, browser, messages } = links('en', async (command, args) => sent.push([command, args.url]), desktop);
    const urls = ['https://example.org/', 'https://example.org/report?body=%23test', 'mailto:test@example.org?subject=Test'];
    for (const url of urls) await open(url);
    assert.deepEqual(browser, []);
    assert.deepEqual(sent, urls.map(url => ['plugin:opener|open_url', url]));
    assert.deepEqual(messages, []);
  });

  test(`${app} says that a link could not be opened, without a browser retry`, async t => {
    t.mock.method(console, 'warn', () => {});
    for (const language of ['de', 'en']) {
      const { open, browser, messages } = links(language, async () => { throw new Error('No matching activity'); }, desktop);
      await open('mailto:test@example.org');
      await open('https://example.org/');
      assert.deepEqual(browser, []);
      assert.match(messages[0], language === 'de' ? /Mail-App/ : /mail app/);
      assert.match(messages[1], language === 'de' ? /öffnen/ : /open/);
    }
  });
}

test('PDF annotations use the host opener only for safe URLs and retain the web fallback', async () => {
  const src = readFileSync(new URL('../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
  const section = (start, end) => src.slice(src.indexOf(start), src.indexOf(end, src.indexOf(start)));
  const make = Function('host', 'window', 'workspaceSnapshotRef', 'showToast', 'tr',
    section('function normalizeShellHost(', 'export function mount(') +
    section('const SAFE_LINK_PROTOCOLS', 'function linkViewportBox(') +
    'const shell = normalizeShellHost(host);' +
    section('const onFollow = async (event)', 'window.addEventListener(PDF_LINK_FOLLOW_EVENT') +
    'return onFollow;');
  const seen = [];
  for (const host of [{ version: 1, openExternal: url => seen.push(['host', url]) }, null]) {
    const follow = make(host, { open: url => seen.push(['browser', url]) },
      { current: { docs: [{ id: 'a' }] } }, () => seen.push('blocked'), createI18n(de, 'en').t);
    for (const url of ['https://example.org/', 'file:///example']) await follow({ detail: { documentId: 'a', url } });
  }
  assert.deepEqual(seen, [['host', 'https://example.org/'], 'blocked', ['browser', 'https://example.org/'], 'blocked']);
});

test('both apps accept the four PDF link schemes in the host and in the opener permission of every document window', async () => {
  const urls = ['http://example.org/', 'https://example.org/', 'mailto:test@example.org', 'tel:+12025550123'];
  for (const desktop of [false, true]) {
    const calls = [];
    const { open, browser, messages } = links('en', async (_, { url }) => calls.push(url), desktop);
    for (const url of [...urls, 'content://example', 'file:///example', 'intent://example']) await open(url);
    assert.deepEqual(calls, urls);
    assert.deepEqual(browser, []);
    assert.equal(messages.length, 3);
  }

  const root = new URL('../../src-tauri/capabilities/', import.meta.url);
  const capabilities = readdirSync(root).filter(name => name.endsWith('.json'))
    .map(name => JSON.parse(readFileSync(new URL(name, root), 'utf8')));
  for (const [platform, window] of [['android', 'main'], ['linux', 'main'], ['linux', 'doc-*'], ['windows', 'main'], ['windows', 'doc-*']]) {
    const scopes = new Set(capabilities
      .filter(cap => cap.windows.includes(window) && (!cap.platforms || cap.platforms.includes(platform)))
      .flatMap(cap => cap.permissions.filter(p => p.identifier === 'opener:allow-open-url'))
      .flatMap(p => p.allow.map(entry => entry.url)));
    assert.deepEqual([...scopes].sort(), ['http://*', 'https://*', 'mailto:*', 'tel:*'], `${platform}, ${window}`);
  }
});

test('An app explains a rejected PDF annotation without storing or dispatching its address', () => {
  const src = readFileSync(new URL('../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
  const section = (start, end) => src.slice(src.indexOf(start), src.indexOf(end, src.indexOf(start)));
  const make = Function('annotations', 'hostOpensLinks', 'tr', 'showToast', 'window',
    section('const SAFE_LINK_PROTOCOLS', 'function PdfPageLinks(') +
    'const viewport = { convertToViewportRectangle: rect => rect }, page = { id: "p" }, doc = { id: "d" }, pageIndex = 0;' +
    section('const found = [];\n      for (const [index, annotation]', '// Plain-text web addresses') +
    'const lastFollowRef = { current: null };' +
    section('const follow = (link, event) => {', 'return (\n    <div className={`oo-pdf-link-layer') +
    'return { found, follow };');
  const annotation = { id: '4R', subtype: 'Link', rect: [1, 2, 20, 40], unsafeUrl: 'ftp://example.org/ab' };
  const notices = [];
  assert.deepEqual(make([annotation], false).found, [], 'still omitted in the browser');
  for (const lang of ['de', 'en']) {
    const { found, follow } = make([annotation], true, createI18n(de, lang).t,
      (message, type) => notices.push([message, type]), { dispatchEvent: () => assert.fail('must never follow a refused link') });
    assert.equal(found.length, 1);
    assert.equal(found[0].url, '');
    assert.ok(!JSON.stringify(found).includes(annotation.unsafeUrl));
    follow(found[0], {});
    assert.match(notices.at(-1)[0], lang === 'de' ? /Sicherheitsgründen/ : /safety reasons/);
    assert.equal(notices.at(-1)[1], 'warning');
  }
});

test('every app hands its opener to the PDF and to the licence list, the browser keeps its own way', () => {
  const host = readFileSync(new URL('../../web/src/shell.tsx', import.meta.url), 'utf8');
  assert.match(host, /const inApp = inDesktopApp \|\| androidApp;/);
  assert.match(host, /openExternal: inApp \? openExternal : undefined,/);
  assert.match(host, /showLicences\(inApp \? openExternal : undefined\)/);
});

test('a licence link goes to the opener once per press, by the left and the middle button only', () => {
  const src = readFileSync(new URL('../../web/src/licenses-view.js', import.meta.url), 'utf8');
  const start = src.indexOf('    const open = (event) =>');
  const listeners = {}, opened = [];
  Function('dialog', 'openExternal', src.slice(start, src.indexOf('  }\n  dialog.hidden', start)))(
    { addEventListener: (type, run) => { listeners[type] = run; } }, url => opened.push(url));
  const press = (type, button, link = { href: 'https://example.org/licence' }) => {
    let prevented = false;
    listeners[type]({ button, target: { closest: () => link }, preventDefault: () => { prevented = true; } });
    return prevented;
  };
  assert.equal(press('click', 0), true);
  assert.equal(press('auxclick', 1), true);
  assert.equal(press('auxclick', 2), false);
  assert.equal(press('click', 0, null), false);
  assert.deepEqual(opened, ['https://example.org/licence', 'https://example.org/licence']);
});
