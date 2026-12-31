import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';

import worker, { formatDate, formatSize, injectRelease, PROJECTS_CLIENT_ID, PUBLISHER_DOMAIN_FILE } from './worker.js';
import { DOWNLOADS } from './downloads.config.mjs';
import { startServer } from './serve.mjs';

const PROJECTS_UPDATES = DOWNLOADS.projects.updates;

// The update server is mocked: every request to updates.bergwork.app goes to `updates`, which tests replace.
const realFetch = globalThis.fetch;
const files = {
  'bergwork-projects_0.1.1_amd64.AppImage': ['83d7441fdc716abfd1dfa71f03445317a4e779911894a4e270794266d1768beb', 98_765_432],
  'bergwork-projects_0.1.1_amd64.deb': ['9d3c078e70d9a7e046d39901bb2e6faab8a230e85e5cb81dc6e7099d3984f096', 12_345_678],
  'bergwork-projects_0.1.1_x64-setup.exe': ['11972431f6aa1a899fc39b4f9388b284705ca19e0351229b0bd2d2cd9a7f69f6', 8_765_432],
};
const manifest = {
  version: '0.1.1',
  notes: '- Fenster passt.',
  notesI18n: { de: '- Das Fenster passt <klein>.', en: '- The window now fits small screens <1366 × 768>.' },
  pub_date: '2026-11-13T04:16:03.634Z',
  platforms: {},
};
function healthyUpdates(url, init = {}) {
  const { pathname } = new URL(url);
  if (pathname === '/projects/stable/latest.json') return Response.json(manifest);
  if (pathname === '/projects/stable/0.1.1/SHA256SUMS') {
    return new Response(Object.entries(files).map(([name, [hash]]) => `${hash}  ${name}`).join('\n') + '\n');
  }
  const apk = /^\/android\/(projects|pdf)\/stable\/latest\.json$/.exec(pathname);
  if (apk) {
    const file = (abi) => ({ abi, sha256: (abi === 'arm64' ? 'a' : 'b').repeat(64), size: 55_690_700, url: `https://updates.bergwork.app/android/${apk[1]}/stable/bergwork-${apk[1]}-0.1.0-${abi}.apk` });
    return Response.json({ version: '0.1.0', date: '2026-11-12T06:00:00Z', files: [file('x86_64'), file('arm64')] });
  }
  const mac = /^\/mac\/(projects|pdf|image)\/stable\/(.*)$/.exec(pathname);
  if (mac?.[2] === 'latest.json') return Response.json({ version: '0.3.0', notesI18n: { de: '- Mac.', en: '- Mac.' }, pub_date: '2026-11-15T00:00:00Z' });
  if (mac?.[2] === '0.3.0/SHA256SUMS') return new Response(['_universal.dmg', '_universal.app.tar.gz'].map((ending) => `${'d'.repeat(64)}  bergwork-${mac[1]}_0.3.0${ending}`).join('\n'));
  if (mac && init.method === 'HEAD') return new Response(null, { headers: { 'Content-Length': '90000000' } });
  const other = /^\/(pdf|image)\/stable\/(.*)$/.exec(pathname);
  if (other?.[2] === 'latest.json') return Response.json({ version: '0.2.0', notesI18n: { de: '- Neu.', en: '- New.' }, pub_date: '2026-11-14T00:00:00Z' });
  if (other && init.method === 'HEAD') return new Response(null, { headers: { 'Content-Length': '70000000' } });
  if (other?.[2] === '0.2.0/SHA256SUMS') return new Response(['_x64-setup.exe', '_amd64.AppImage', '_amd64.deb'].map((ending) => `${'c'.repeat(64)}  bergwork-${other[1]}_0.2.0${ending}`).join('\n'));
  const name = pathname.replace('/projects/stable/0.1.1/', '');
  if (files[name] && init.method === 'HEAD') return new Response(null, { headers: { 'Content-Length': String(files[name][1]) } });
  return new Response('not found', { status: 404 });
}
let updates = healthyUpdates;
const upstreamCalls = [];

let server;
let env;
before(async () => {
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('https://updates.bergwork.app/')) {
      upstreamCalls.push({ url, init });
      return updates(url, init);
    }
    return realFetch(input, init);
  };
  const preview = await startServer({ port: 0, quiet: true });
  server = preview.server;
  env = { ASSETS: { fetch: (request) => {
    const url = new URL(request.url);
    return fetch(`${preview.url}${url.pathname}${url.search}`);
  } } };
});
after(() => {
  globalThis.fetch = realFetch;
  return new Promise((resolve) => server.close(resolve));
});
beforeEach(() => { updates = healthyUpdates; upstreamCalls.length = 0; });

for (const [pathname, destination] of [
  ['/app/pdf', 'pdf-tools'],
  ['/app/pdf/', 'pdf-tools'],
  ['/app/pdf/share-target', 'pdf-tools'],
  ['/app/pdf/share-target/nested?sample&name=a%20b', 'pdf-tools?sample&name=a%20b'],
  ['/app/pdf/?sample', 'pdf-tools?sample'],
  ['/app/image', 'image-pro'],
  ['/app/image/?sample', 'image-pro?sample'],
  ['/app/image/assets/old.js?x=1&x=2', 'image-pro?x=1&x=2'],
]) {
  test(`${pathname} redirects permanently to Fernwork`, async () => {
    const response = await worker.fetch(new Request(`https://bergwork.app${pathname}`), env);
    assert.equal(response.status, 301);
    assert.equal(response.headers.get('location'), `https://fernwork.net/tools/${destination}`);
  });
}

test('legacy share POST reaches the redirect without handling files', async () => {
  const response = await worker.fetch(new Request('https://bergwork.app/app/pdf/share-target', { method: 'POST' }), env);
  assert.equal(response.status, 301);
  assert.equal(response.headers.get('location'), 'https://fernwork.net/tools/pdf-tools');
});

test('HTTP still upgrades to HTTPS with the full path and query', async () => {
  for (const pathname of ['/?sample', '/app/pdf/share-target?sample', '/app/image/?sample']) {
    const response = await worker.fetch(new Request(`http://bergwork.app${pathname}`), env);
    assert.equal(response.status, 301);
    assert.equal(response.headers.get('location'), `https://bergwork.app${pathname}`);
  }
});

test('home, choice and product pages reach the built static assets with 200', async () => {
  for (const origin of ['https://bergwork.app', 'http://localhost', 'http://127.0.0.1']) {
    for (const pathname of ['/', '/download/', '/download/pdf/', '/de/download/image/']) {
      const response = await worker.fetch(new Request(`${origin}${pathname}`), env);
      assert.equal(response.status, 200, pathname);
      assert.doesNotMatch(await response.text(), /href="\/app\//);
    }
  }
});

test('the roadmap is gone: old addresses lead home in their language', async () => {
  for (const [from, to] of [['/roadmap/', '/'], ['/roadmap', '/'], ['/de/roadmap/', '/de/']]) {
    const response = await worker.fetch(new Request(`https://bergwork.app${from}`), env);
    assert.equal(response.status, 301);
    assert.equal(response.headers.get('location'), `https://bergwork.app${to}`);
  }
});

test('the Projects demo opens the general office unless the address names a sample', async () => {
  for (const [from, to] of [
    ['/demo/projects/', '/demo/projects/?seed=allgemein'],
    ['/demo/projects', '/demo/projects/?seed=allgemein'],
    ['/demo/projects/?lang=de&view=tasks', '/demo/projects/?lang=de&view=tasks&seed=allgemein'],
  ]) {
    const response = await worker.fetch(new Request(`https://bergwork.app${from}`), env);
    assert.equal(response.status, 302, from);
    assert.equal(response.headers.get('location'), `https://bergwork.app${to}`);
  }
  const passed = [];
  const assets = { ...env, ASSETS: { fetch: (request) => { passed.push(request.url); return new Response('demo'); } } };
  const kept = ['/demo/projects/?seed=allgemein&lang=en', '/demo/projects/?seed=neu', '/demo/projects/assets/index.js'];
  for (const address of kept) assert.equal((await worker.fetch(new Request(`https://bergwork.app${address}`), assets)).status, 200, address);
  assert.deepEqual(passed, kept.map((address) => `https://bergwork.app${address}`));
  const config = await readFile(new URL('./wrangler.jsonc', import.meta.url), 'utf8');
  for (const route of ['/demo/projects', '/demo/projects/']) assert.match(config, new RegExp(`"run_worker_first":\\s*\\[[^\\]]*"${route}"`));
});

/** What a visitor sees: everything inside an element with `hidden` is gone (the switched parts are not nested in each other). */
async function seen(pathname) {
  const html = await (await worker.fetch(new Request(`https://bergwork.app${pathname}`), env)).text();
  const shown = (platform, when) => new RegExp(`<div data-package="${platform}" data-when="${when}">`).test(html);
  return { html, ready: (platform) => shown(platform, 'ready') && !shown(platform, 'soon'), soon: (platform) => shown(platform, 'soon') && !shown(platform, 'ready'),
    any: /<div data-any="ready">/.test(html) && /<div data-any="soon" hidden>/.test(html) };
}
const without = (...missing) => (url, init) => (missing.some((part) => new URL(url).pathname.startsWith(part)) ? new Response('not found', { status: 404 }) : healthyUpdates(url, init));

test('the site never points at the test channel and names no version', async () => {
  for (const entry of Object.values(DOWNLOADS)) for (const address of [entry.updates, entry.android, entry.mac]) assert.match(address, /\/stable(?:\/latest\.json)?$/);
  assert.doesNotMatch(await readFile(new URL('./downloads.config.mjs', import.meta.url), 'utf8'), /\d+\.\d+\.\d+/);
});

test('with every feed there, every package of the three apps can be downloaded', async () => {
  for (const [product, platforms] of [['projects', ['windows', 'macos', 'linux', 'deb', 'android']], ['pdf', ['windows', 'macos', 'linux', 'deb', 'android']], ['image', ['windows', 'macos', 'linux', 'deb']]]) {
    for (const lang of ['', '/de']) {
      const page = await seen(`${lang}/download/${product}/`);
      assert.ok(page.any);
      for (const platform of platforms) assert.ok(page.ready(platform), `${lang} ${product} ${platform}`);
      assert.doesNotMatch(page.html, /data-release=/);
    }
  }
});

test('a product without a feed says “coming soon”, its addresses lead to its own page', async () => {
  updates = without('/image/', '/mac/image/');
  for (const [lang, word] of [['', 'Coming soon'], ['/de', 'Kommt bald']]) {
    const { html, any } = await seen(`${lang}/download/image/`);
    assert.equal(any, false);
    assert.match(html, /<div data-any="soon">/);
    assert.match(html, /<div data-any="ready" hidden>/);
    assert.ok(html.includes(word));
    for (const name of ['windows', 'macos', 'linux', 'deb', 'SHA256SUMS', 'latest.json']) {
      const response = await worker.fetch(new Request(`https://bergwork.app${lang}/download/image/${name}`), env);
      assert.equal(response.status, 302, name);
      assert.equal(response.headers.get('location'), `https://bergwork.app${lang}/download/image/`);
    }
  }
  assert.ok((await seen('/download/pdf/')).ready('windows'), 'the other products stay as they are');
});

test('a missing APK feed only affects Android, and it appears by itself once it is there', async () => {
  updates = without('/android/pdf/');
  const before = await seen('/download/pdf/');
  assert.ok(before.any && before.ready('windows') && before.soon('android'));
  assert.equal((await worker.fetch(new Request('https://bergwork.app/download/pdf/android'), env)).headers.get('location'), 'https://bergwork.app/download/pdf/');
  updates = healthyUpdates;
  const after = await seen('/download/pdf/');
  assert.ok(after.ready('android'));
  assert.ok(after.html.includes('Version <span>0.1.0</span>'), 'the APK names its own version');
  updates = without('/pdf/', '/mac/pdf/');
  const alone = await seen('/download/pdf/');
  assert.ok(alone.any && alone.ready('android') && alone.soon('windows'));
});

test('the Mac package has its own version and feed, and the other systems do not wait for it', async () => {
  const page = await seen('/download/pdf/');
  assert.ok(page.ready('macos') && page.html.includes('Version <span>0.3.0</span>'));
  assert.ok(page.html.includes('What is new in 0.2.0'), 'the notes stay those of the desktop release');
  updates = without('/mac/');
  const before = await seen('/download/pdf/');
  assert.ok(before.soon('macos') && before.ready('windows') && before.ready('android'));
});

test('a package missing from the release is “coming soon”, the others stay', async () => {
  updates = (url, init) => (url.endsWith('SHA256SUMS') ? new Response(`${files['bergwork-projects_0.1.1_amd64.deb'][0]}  bergwork-projects_0.1.1_amd64.deb\n`) : healthyUpdates(url, init));
  const page = await seen('/download/projects/');
  assert.ok(page.ready('deb') && page.soon('windows') && page.soon('linux'));
});

test('each product gives only its own files', async () => {
  for (const [product, platform, end] of [
    ['pdf', 'windows', '/pdf/stable/0.2.0/bergwork-pdf_0.2.0_x64-setup.exe'],
    ['image', 'linux', '/image/stable/0.2.0/bergwork-image_0.2.0_amd64.AppImage'],
    ['pdf', 'macos', '/mac/pdf/stable/0.3.0/bergwork-pdf_0.3.0_universal.dmg'],
    ['pdf', 'android', '/android/pdf/stable/bergwork-pdf-0.1.0-arm64.apk'],
    ['projects', 'android', '/android/projects/stable/bergwork-projects-0.1.0-arm64.apk'],
  ]) {
    const response = await worker.fetch(new Request(`https://bergwork.app/download/${product}/${platform}`), env);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), `https://updates.bergwork.app${end}`);
  }
  const image = await worker.fetch(new Request('https://bergwork.app/download/image/android'), env);
  assert.equal(image.headers.get('location'), 'https://bergwork.app/download/image/');
});

test('a product page shows one product: its own links above, the other two only as a way out', async () => {
  for (const [product, others] of [['projects', ['pdf', 'image']], ['pdf', ['projects', 'image']], ['image', ['projects', 'pdf']]]) {
    const { html } = await seen(`/download/${product}/`);
    const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
    assert.ok(main.includes(`href="/download/${product}/windows"`));
    for (const other of others) {
      assert.doesNotMatch(html, new RegExp(`href="/download/${other}/(?:windows|macos|linux|deb|android)"`));
      assert.ok(main.indexOf(`/download/${other}/`) > main.indexOf('other-products'), `${other} on the page of ${product}`);
    }
    assert.match(html.slice(0, html.indexOf('<main')), /<a class="btn sm" href="\/download\/"/, 'the header leads to the choice of apps');
  }
});

test('a package taken off in the config is not asked for and has no download', async () => {
  const off = { ...DOWNLOADS, pdf: { ...DOWNLOADS.pdf, platforms: { windows: { open: false } } } };
  const response = await worker.fetch(new Request('https://bergwork.app/download/pdf/windows'), { ...env, DOWNLOADS: off });
  assert.equal(response.headers.get('location'), 'https://bergwork.app/download/pdf/');
  assert.deepEqual(upstreamCalls, []);
});

test('Projects download links answer 302 with the current file of each package', async () => {
  for (const [platform, name] of [
    ['windows', 'bergwork-projects_0.1.1_x64-setup.exe'],
    ['linux', 'bergwork-projects_0.1.1_amd64.AppImage'],
    ['deb', 'bergwork-projects_0.1.1_amd64.deb'],
  ]) {
    for (const method of ['GET', 'HEAD']) {
      const response = await worker.fetch(new Request(`https://bergwork.app/download/projects/${platform}`, { method }), env);
      assert.equal(response.status, 302, `${method} ${platform}`);
      assert.equal(response.headers.get('location'), `${PROJECTS_UPDATES}/0.1.1/${name}`);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
  }
});

test('the update server is asked with a short edge cache, manifest first', async () => {
  const desktopOnly = { ...DOWNLOADS, projects: { ...DOWNLOADS.projects, platforms: { ...DOWNLOADS.projects.platforms, android: { open: false }, macos: { open: false } } } };
  await worker.fetch(new Request('https://bergwork.app/download/projects/linux'), { ...env, DOWNLOADS: desktopOnly });
  assert.deepEqual(upstreamCalls.map((call) => call.url), [`${PROJECTS_UPDATES}/latest.json`, `${PROJECTS_UPDATES}/0.1.1/SHA256SUMS`]);
  for (const call of upstreamCalls) assert.deepEqual(call.init.cf, { cacheTtl: 60, cacheEverything: true });
});

test('SHA256SUMS and latest.json describe the current release', async () => {
  const sums = await worker.fetch(new Request('https://bergwork.app/download/projects/SHA256SUMS'), env);
  assert.equal(sums.status, 302);
  assert.equal(sums.headers.get('location'), `${PROJECTS_UPDATES}/0.1.1/SHA256SUMS`);
  const latest = await worker.fetch(new Request('https://bergwork.app/download/projects/latest.json'), env);
  assert.equal(latest.status, 200);
  assert.match(latest.headers.get('content-type'), /application\/json/);
  const body = await latest.json();
  assert.equal(body.version, '0.1.1');
  assert.equal(body.date, '2026-11-13');
  assert.equal(body.channel, 'stable');
  assert.deepEqual(body.files.map((file) => [file.platform, file.download, file.size]), [
    ['windows', '/download/projects/windows', 8_765_432],
    ['linux', '/download/projects/linux', 98_765_432],
    ['deb', '/download/projects/deb', 12_345_678],
    ['android', '/download/projects/android', 55_690_700],
    ['macos', '/download/projects/macos', 90_000_000],
  ]);
  assert.equal(body.files[0].sha256, files['bergwork-projects_0.1.1_x64-setup.exe'][0]);
});

test('a broken update server gives a readable 503 page instead of a broken link', async () => {
  const failures = {
    'manifest 500': () => new Response('error', { status: 500 }),
    'network error': () => { throw new TypeError('fetch failed'); },
    'odd version': (url) => (url.endsWith('latest.json') ? Response.json({ ...manifest, version: '../../evil' }) : healthyUpdates(url)),
    'SHA256SUMS missing': (url) => (url.endsWith('SHA256SUMS') ? new Response('not found', { status: 404 }) : healthyUpdates(url)),
    'two Windows installers': (url) => (url.endsWith('SHA256SUMS')
      ? new Response(`${'a'.repeat(64)}  a_x64-setup.exe\n${'b'.repeat(64)}  b_x64-setup.exe\n`) : healthyUpdates(url)),
  };
  for (const [name, failure] of Object.entries(failures)) {
    updates = failure;
    const response = await worker.fetch(new Request('https://bergwork.app/download/projects/windows'), env);
    assert.equal(response.status, 503, name);
    assert.equal(response.headers.get('location'), null);
    assert.equal(response.headers.get('retry-after'), '300');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(response.headers.get('content-type'), /text\/html/);
    const html = await response.text();
    assert.match(html, /Not available right now/, name);
    assert.match(html, /href="\/download\/"/);
  }
});

test('other Projects download paths and methods are refused', async () => {
  assert.equal((await worker.fetch(new Request('https://bergwork.app/download/projects/macos'), env)).status, 302);
  assert.equal((await worker.fetch(new Request('https://bergwork.app/download/other/windows'), env)).status, 404);
  assert.equal((await worker.fetch(new Request('https://bergwork.app/download/projects/windows', { method: 'POST' }), env)).status, 405);
});

test('the download page shows version, date, files, sizes, digests and notes without JavaScript', async () => {
  const html = await (await worker.fetch(new Request('https://bergwork.app/download/projects/'), env)).text();
  assert.match(html, /Version <strong>0\.1\.1<\/strong>/);
  assert.match(html, /<time datetime="2026-11-13">13 November 2026<\/time>/);
  for (const [name, [hash, size]] of Object.entries(files)) {
    assert.ok(html.includes(name), name);
    assert.ok(html.includes(`<code>${hash}</code>`), hash);
    assert.ok(html.includes(formatSize(size)), formatSize(size));
  }
  assert.match(html, /What is new in 0\.1\.1/);
  assert.match(html, /small screens &lt;1366 × 768&gt;/);
  assert.doesNotMatch(html, /data-release=/);
  for (const platform of ['windows', 'linux', 'deb']) assert.ok(html.includes(`href="/download/projects/${platform}"`));
});

test('without the update server the page keeps its static text and still links the downloads', async () => {
  updates = () => { throw new TypeError('fetch failed'); };
  const response = await worker.fetch(new Request('https://bergwork.app/download/projects/'), env);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /data-release="version"/);
  assert.match(html, /href="\/download\/projects\/windows"/);
});

test('without an answer only packages known to be out have a link', async () => {
  const failures = {
    'no answer in time': () => { throw new DOMException('timed out', 'TimeoutError'); },
    'server error': () => new Response('error', { status: 500 }),
    'only the APK list fails': (url, init) => (url.includes('/android/') ? new Response('error', { status: 500 }) : healthyUpdates(url, init)),
  };
  for (const [name, failure] of Object.entries(failures)) {
    updates = failure;
    for (const lang of ['', '/de']) {
      for (const [product, { platforms }] of Object.entries(DOWNLOADS)) {
        const page = await seen(`${lang}/download/${product}/`);
        assert.ok(page.any, `${name}: ${lang} ${product}`);
        for (const [platform, { open, published }] of Object.entries(platforms)) {
          if (open) assert.ok(published ? page.ready(platform) : page.soon(platform), `${name}: ${lang} ${product} ${platform}`);
        }
      }
    }
  }
});

test('overview and PDF page promise Android for PDF only once its package is out', async () => {
  const out = DOWNLOADS.pdf.platforms.android.published;
  for (const [lang, soon] of [['', 'Android coming soon'], ['/de', 'Android kommt bald']]) {
    const overview = (await seen(`${lang}/download/`)).html;
    const card = overview.slice(overview.indexOf('<article id="pdf">'), overview.indexOf('<article id="image">'));
    assert.match(card, /Android/);
    assert.equal(card.includes(soon), !out, `${lang} overview`);
    assert.equal((await seen(`${lang}/pdf/`)).html.includes(soon), !out, `${lang} PDF page`);
  }
});

test('release injection escapes values and leaves unknown markers alone', () => {
  const html = injectRelease('<p data-release="version">x</p><p data-release="other">keep</p>', {
    version: '1.0.0', date: null, notes: { en: '' }, files: {},
  });
  assert.equal(html, '<p>1.0.0</p><p data-release="other">keep</p>');
});

test('commands in the release notes are code, everything else stays text', () => {
  const html = injectRelease('<div data-release="notes" hidden></div>', { version: '1.0.0', date: null, files: {}, notes: { en: '- On the command line: `--mcp-install`, `a <b>`.\n- One ` alone stays.' } });
  assert.match(html, /<li>On the command line: <code>--mcp-install<\/code>, <code>a &lt;b&gt;<\/code>\.<\/li>/);
  assert.match(html, /<li>One ` alone stays\.<\/li>/);
});

test('Projects pages and download links run through the Worker', async () => {
  const config = await readFile(new URL('./wrangler.jsonc', import.meta.url), 'utf8');
  for (const route of ['/projects/', '/download', '/download/*', '/roadmap/']) {
    assert.match(config, new RegExp(`"run_worker_first":\\s*\\[[^\\]]*"${route.replaceAll('*', '\\*')}"`));
  }
});

test('German download links answer 302 like the English ones', async () => {
  for (const [platform, name] of [['windows', 'bergwork-projects_0.1.1_x64-setup.exe'], ['deb', 'bergwork-projects_0.1.1_amd64.deb']]) {
    const response = await worker.fetch(new Request(`https://bergwork.app/de/download/projects/${platform}`), env);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), `${PROJECTS_UPDATES}/0.1.1/${name}`);
  }
  const sums = await worker.fetch(new Request('https://bergwork.app/de/download/projects/SHA256SUMS'), env);
  assert.equal(sums.headers.get('location'), `${PROJECTS_UPDATES}/0.1.1/SHA256SUMS`);
});

test('a German download link without the update server gets the German 503 page', async () => {
  updates = () => { throw new TypeError('fetch failed'); };
  const response = await worker.fetch(new Request('https://bergwork.app/de/download/projects/linux'), env);
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('retry-after'), '300');
  const html = await response.text();
  assert.match(html, /<html lang="de">/);
  assert.match(html, /Gerade nicht erreichbar/);
  assert.match(html, /href="\/de\/download\/"/);
});

test('the German download page gets German dates, sizes and notes', async () => {
  const html = await (await worker.fetch(new Request('https://bergwork.app/de/download/projects/'), env)).text();
  assert.match(html, /<html lang="de">/);
  assert.match(html, /Version <strong>0\.1\.1<\/strong>/);
  assert.match(html, /<time datetime="2026-11-13">13\. November 2026<\/time>/);
  assert.ok(html.includes('8,8 MB'), 'decimal comma');
  assert.ok(html.includes('99 MB'));
  assert.match(html, /<h3>Neu in 0\.1\.1<\/h3><ul><li>Das Fenster passt &lt;klein&gt;\.<\/li><\/ul>/);
  assert.doesNotMatch(html, /What is new/);
  assert.doesNotMatch(html, /data-release=/);
  for (const platform of ['windows', 'linux', 'deb']) assert.ok(html.includes(`href="/de/download/projects/${platform}"`));
});

test('German dates and sizes', () => {
  assert.equal(formatDate('2026-03-01', 'de'), '1. März 2026');
  assert.equal(formatDate('2026-03-01'), '1 March 2026');
  assert.equal(formatSize(9_043_405, 'de'), '9,0 MB');
  assert.equal(formatSize(121_707_000, 'de'), '122 MB');
});

test('unknown German addresses get the German 404 page', async () => {
  const response = await worker.fetch(new Request('https://bergwork.app/de/gibt-es-nicht/'), env);
  assert.equal(response.status, 404);
  assert.match(await response.text(), /Seite nicht gefunden/);
});

test('German pages run through the Worker', async () => {
  const config = await readFile(new URL('./wrangler.jsonc', import.meta.url), 'utf8');
  assert.match(config, /"run_worker_first":\s*\[[^\]]*"\/de\/\*"/);
});

test('consent page: success, error and no result, language from the browser, without JavaScript', async () => {
  const get = (path, lang) => worker.fetch(new Request(`https://bergwork.app${path}`, { headers: lang ? { 'Accept-Language': lang } : {} }), env);
  const ok = await get('/freigabe?admin_consent=True&tenant=11111111-2222-4333-8444-555555555555', 'de-DE,de;q=0.9,en;q=0.8');
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-language'), 'de');
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  const okHtml = await ok.text();
  assert.match(okHtml, /<div data-consent="ok">\s*<h1>Freigabe erteilt\./);
  assert.match(okHtml, /<div data-consent="error" hidden>/);
  assert.match(okHtml, /<p class="consent-detail" data-consent-tenant>Mandant <code>11111111-2222-4333-8444-555555555555<\/code><\/p>/);
  // The language switch keeps the result.
  assert.match(okHtml, /<a class="l lang" href="\/freigabe\/\?admin_consent=True&amp;tenant=11111111-2222-4333-8444-555555555555"/);
  const err = await get('/freigabe?error=access_denied&error_description=AADSTS65004%3A+User+declined+to+consent+%3Cb%3E.%0D%0ATrace+ID%3A+abc', 'en-US,en;q=0.9');
  assert.equal(err.headers.get('content-language'), 'en');
  const errHtml = await err.text();
  assert.match(errHtml, /<div data-consent="error">\s*<h1>Approval not granted\./);
  assert.match(errHtml, /data-consent-message>Message from Microsoft <code>AADSTS65004: User declined to consent &lt;b&gt;\.<\/code><\/p>/);
  assert.doesNotMatch(errHtml, /Trace ID/);
  const bare = await (await get('/freigabe?error=access_denied', 'en')).text();
  assert.match(bare, /data-consent-message>Message from Microsoft <code>access_denied<\/code>/);
  for (const path of ['/freigabe?admin_consent=False', '/freigabe?admin_consent=True&error=server_error']) {
    const html = await (await get(path, 'de')).text();
    assert.match(html, /<div data-consent="error">\s*<h1>Freigabe nicht erteilt\./, path);
    assert.match(html, /<div data-consent="ok" hidden>/, path);
  }
  assert.match(await (await get('/freigabe?admin_consent=False', 'de')).text(), /data-consent-message hidden>/);
  const okNoTenant = await (await get('/freigabe?admin_consent=true', 'en')).text();
  assert.match(okNoTenant, /<div data-consent="ok">/);
  assert.match(okNoTenant, /data-consent-tenant hidden>/);
  const none = await get('/freigabe', 'fr-FR,fr;q=0.9');
  assert.match(await none.text(), /<div data-consent="none">\s*<h1>Approval for Projects\./);
  const de = await get('/de/freigabe/?admin_consent=True', 'en');
  assert.match(await de.text(), /Freigabe erteilt/);
  // /freigabe/ is English for good, so the switch from German leads there even in a German browser.
  const en = await get('/freigabe/?admin_consent=True', 'de-DE');
  assert.equal(en.headers.get('content-language'), 'en');
  assert.match(await en.text(), /Approval granted/);
});

test('consent page runs through the Worker and is not indexed', async () => {
  const config = await readFile(new URL('./wrangler.jsonc', import.meta.url), 'utf8');
  for (const route of ['/freigabe', '/freigabe/']) assert.match(config, new RegExp(`"run_worker_first":\\s*\\[[^\\]]*"${route}"`));
  const html = await (await worker.fetch(new Request('https://bergwork.app/freigabe/'), env)).text();
  assert.match(html, /<meta name="robots" content="noindex"/);
});

test('publisher domain file for Microsoft Entra: JSON over HTTPS, no redirect, the Projects app id', async () => {
  const response = await worker.fetch(new Request(`https://bergwork.app${PUBLISHER_DOMAIN_FILE}`), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('location'), null);
  assert.match(response.headers.get('content-type'), /^application\/json/);
  assert.deepEqual(await response.json(), { associatedApplications: [{ applicationId: PROJECTS_CLIENT_ID }] });
  // dieselbe Client-ID wie in der App (domain/access.ts BERGWORK_CLIENT_ID)
  const access = await readFile(new URL('../../apps/bergwork-projects/src/domain/access.ts', import.meta.url), 'utf8');
  assert.match(access, new RegExp(`BERGWORK_CLIENT_ID = "${PROJECTS_CLIENT_ID}"`));
  const config = await readFile(new URL('./wrangler.jsonc', import.meta.url), 'utf8');
  assert.match(config, /"run_worker_first":\s*\[[^\]]*"\/\.well-known\/microsoft-identity-association\.json"/);
});
