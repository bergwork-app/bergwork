import test from 'node:test';
import { createI18n } from '../../../../packages/web-kit/src/i18n.js';
import de from '../../../../packages/pdf-editor/src/pdf-editor/i18n/de.js';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

function links(language, invoke) {
  const source = readFileSync(new URL('../../web/src/desktopWindow.ts', import.meta.url), 'utf8');
  const body = stripTypeScriptTypes(source.slice(source.indexOf('interface TauriWindow')).replaceAll('export ', ''));
  const browser = [], messages = [];
  const open = Function('desktopTauri', 'androidApp', 'globalThis', 'navigator', 'window', 'location', 'showToast',
    body + '\nreturn openExternal;')(undefined, true, { __TAURI__: { core: { invoke } } }, { language },
      { open: url => browser.push(url) }, { set href(url) { browser.push(url); } }, text => messages.push(text));
  return { open, browser, messages };
}

test('Android sends legal, report and mail links to the system once, without navigating the editor', async () => {
  const sent = [];
  const { open, browser, messages } = links('en', async (command, args) => sent.push([command, args.url]));
  const urls = ['https://example.org/', 'https://example.org/report?body=%23test', 'mailto:test@example.org?subject=Test'];
  for (const url of urls) await open(url);
  assert.deepEqual(browser, []);
  assert.deepEqual(sent, urls.map(url => ['plugin:opener|open_url', url]));
  assert.deepEqual(messages, []);
});

test('missing Android handlers give visible feedback without a browser retry', async () => {
  for (const language of ['de', 'en']) {
    const { open, browser, messages } = links(language, async () => { throw new Error('No matching activity'); });
    await open('mailto:test@example.org');
    await open('https://example.org/');
    assert.deepEqual(browser, []);
    assert.match(messages[0], language === 'de' ? /Mail-App/ : /mail app/);
    assert.match(messages[1], language === 'de' ? /öffnen/ : /open/);
  }
});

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

test('Android accepts the four PDF link schemes in both the host and the opener permission', async () => {
  const calls = [];
  const { open, browser, messages } = links('en', async (_, { url }) => calls.push(url));
  const urls = ['http://example.org/', 'https://example.org/', 'mailto:test@example.org', 'tel:+12025550123'];
  for (const url of [...urls, 'content://example', 'file:///example', 'intent://example']) await open(url);
  assert.deepEqual(calls, urls);
  assert.deepEqual(browser, []);
  assert.equal(messages.length, 3);

  const root = new URL('../../src-tauri/capabilities/', import.meta.url);
  const scopes = readdirSync(root).filter(name => name.endsWith('.json'))
    .map(name => JSON.parse(readFileSync(new URL(name, root), 'utf8')))
    .filter(cap => cap.windows.includes('main') && (!cap.platforms || cap.platforms.includes('android')))
    .flatMap(cap => cap.permissions.filter(p => p.identifier === 'opener:allow-open-url'))
    .flatMap(p => p.allow.map(entry => entry.url));
  assert.deepEqual(scopes.sort(), ['http://*', 'https://*', 'mailto:*', 'tel:*']);
});

test('Android explains a rejected PDF annotation without storing or dispatching its address', () => {
  const src = readFileSync(new URL('../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
  const section = (start, end) => src.slice(src.indexOf(start), src.indexOf(end, src.indexOf(start)));
  const make = Function('annotations', 'explainBlockedLinks', 'tr', 'showToast', 'window',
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
