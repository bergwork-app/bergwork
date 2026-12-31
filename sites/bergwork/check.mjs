import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { startServer } from './serve.mjs';
import { DOWNLOADS, PACKAGES, openPlatforms } from './downloads.config.mjs';
import { injectRelease, showPackages } from './worker.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(root, 'dist');
const shots = path.join(root, '.check-out');
const compact = process.env.BERGWORK_COMPACT_CHECK === '1';
async function capture(page, slug) {
  // A full-page screenshot does not scroll. Load the below-the-fold pictures a visitor would see.
  await page.evaluate(async () => {
    const visible = [...document.images].filter((image) => image.getClientRects().length);
    await Promise.all(visible.map(async (image) => {
      image.loading = 'eager';
      try { await image.decode(); }
      catch { throw new Error('Image did not load: ' + image.currentSrc); }
    }));
  });
  await page.screenshot({
    path: path.join(shots, slug + (compact ? '.jpg' : '.png')),
    fullPage: true,
    ...(compact ? { type: 'jpeg', quality: 76 } : {}),
  });
}
// Playwright and axe-core come from the repository's install (the site has no dependencies); override either per machine.
const playwrightPath = process.env.PLAYWRIGHT_PATH ?? fileURLToPath(new URL('../../node_modules/playwright/index.mjs', import.meta.url));
const axePath = process.env.AXE_PATH ?? fileURLToPath(new URL('../../node_modules/axe-core/axe.min.js', import.meta.url));
// Answered by worker.js (302 to the update server or the page of the product), not by a file in dist/; worker.test.mjs covers them.
const workerRoutes = /^(?:\/de)?\/download\/(?:projects|pdf|image)\/(?:windows|macos|linux|deb|android|SHA256SUMS|latest\.json)$/;
// A Chromium that matches the Playwright install, when its own download is missing on this machine.
const launchOptions = { headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {}) };
const routesEn = ['/', '/projects/', '/projects/it/', '/pdf/', '/image/', '/download/', '/download/projects/', '/download/pdf/', '/download/image/', '/download/unavailable/', '/legal/', '/privacy/', '/terms/', '/pricing/', '/license/', '/offline/', '/freigabe/', '/404.html'];
const routes = [...routesEn, ...routesEn.map((route) => `/de${route}`)];
const results = [];
const failures = [];

function record(gate, passed, detail) {
  results.push({ gate, passed, detail });
  if (!passed) failures.push(`${gate}: ${detail}`);
}

async function filesBelow(directory, extension = '') {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const item = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await filesBelow(item, extension));
    else if (!extension || item.endsWith(extension)) files.push(item);
  }
  return files;
}

function localTarget(urlPath) {
  const clean = urlPath.split('#')[0].split('?')[0];
  if (!clean || clean.startsWith('mailto:') || clean.startsWith('tel:') || clean.startsWith('data:')) return null;
  if (/^[a-z]+:/i.test(clean)) return clean;
  const relative = clean.replace(/^\//, '');
  const candidates = clean.endsWith('/') || clean === '' ? [path.join(dist, relative, 'index.html')] : [path.join(dist, relative), path.join(dist, relative, 'index.html')];
  return candidates.find((candidate) => existsSync(candidate)) || candidates[0];
}

function jpegSize(buffer) {
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  for (let at = 2; at < buffer.length - 9;) {
    if (buffer[at] !== 0xff) return null;
    const marker = buffer[at + 1];
    const length = buffer.readUInt16BE(at + 2);
    // SOF0–SOF15 except DHT (C4), JPG (C8) and DAC (CC) carry the frame size.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buffer.readUInt16BE(at + 5), width: buffer.readUInt16BE(at + 7) };
    }
    at += 2 + length;
  }
  return null;
}

function pngSize(buffer) {
  if (buffer.toString('hex', 0, 8) !== '89504e470d0a1a0a') return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

async function staticChecks() {
  // /demo/projects/ is the Projects app's own web build (checked in apps/bergwork-projects), not a page of this site.
  const htmlFiles = (await filesBelow(dist, '.html')).filter((file) => !file.startsWith(path.join(dist, 'demo') + path.sep));
  record('Site-only build', !existsSync(path.join(dist, 'app')), 'no bundled editors under /app/');
  try {
    execFileSync('npx', ['-y', 'html-validate@9', ...htmlFiles], { cwd: root, stdio: 'pipe' });
    record('HTML validity', true, `${htmlFiles.length} pages`);
  } catch (error) {
    record('HTML validity', false, String(error.stdout || error.stderr || error.message).trim().slice(0, 1200));
  }

  const banned = [
    'seamless', 'powerful', 'cutting-edge', 'next-generation', 'revolutionary', 'game-changing',
    'blazing fast', 'effortless', 'robust', 'intuitive', 'world-class', 'unlock', 'supercharge',
    'empower', 'elevate', 'take it to the next level', 'take your work to the next level', 'all-in-one',
    'built for professionals', 'photoshop', 'gimp', 'photopea', 'affinity',
  ];
  const hits = [];
  for (const file of htmlFiles) {
    const content = (await readFile(file, 'utf8')).toLowerCase();
    for (const phrase of banned) if (content.includes(phrase)) hits.push(`${path.relative(dist, file)}: ${phrase}`);
  }
  record('Banned phrases and competitor names', hits.length === 0, hits.length ? hits.join(', ') : 'none found');

  const { default: siteConfig } = await import('./site.config.mjs');
  const siteOrigin = siteConfig.siteUrl ? new URL(siteConfig.siteUrl).origin : '';
  const unresolved = [];
  for (const file of htmlFiles) {
    const content = await readFile(file, 'utf8');
    const attributes = [...content.matchAll(/\b(?:href|src|poster)="([^"]+)"/g)].map((match) => match[1]);
    for (const [, set] of content.matchAll(/\bsrcset="([^"]+)"/g)) {
      for (const candidate of set.split(',')) attributes.push(candidate.trim().split(/\s+/)[0]);
    }
    for (let value of attributes) {
      // Canonical, hreflang and og:url point at the production origin; check them as local paths.
      if (siteOrigin && value.startsWith(siteOrigin)) value = value.slice(siteOrigin.length) || '/';
      // Includes the lazy iframe (data-src) and the fallback shown when no download is available.
      if (/^\/demo\/projects\/?(?:[?#]|$)/.test(value)) {
        const { searchParams } = new URL(value.replaceAll('&amp;', '&'), siteConfig.siteUrl);
        const lang = path.relative(dist, file).startsWith('de' + path.sep) ? 'de' : 'en';
        if (searchParams.get('seed') !== 'allgemein' || searchParams.get('lang') !== lang) {
          unresolved.push(`${path.relative(dist, file)} → expected general office in ${lang}, got ${value}`);
        }
      }
      if (workerRoutes.test(value)) continue;
      const target = localTarget(value);
      if (!target) continue;
      // External links (including Fernwork tools) are navigation, not site assets.
      // Browser gates below still reject third-party runtime requests.
      if (/^[a-z]+:/i.test(target)) continue;
      if (!existsSync(target)) unresolved.push(`${path.relative(dist, file)} → ${value}`);
    }
  }
  const cssFile = (await filesBelow(path.join(dist, 'assets', 'css'), '.css'))[0];
  const css = await readFile(cssFile, 'utf8');
  for (const match of css.matchAll(/url\(['"]?([^)'"\s]+)['"]?\)/g)) {
    const target = localTarget(match[1]);
    if (target && !existsSync(target)) unresolved.push(`CSS → ${match[1]}`);
  }
  if (/__[A-Z][A-Z_0-9]+__/.test(css)) unresolved.push('CSS contains unresolved build tokens');
  record('Internal links and assets', unresolved.length === 0, unresolved.length ? unresolved.join(', ') : 'all resolved');

  // What the site must not say or link before the public day, and what is gone (decisions of 2026-11-13 and 2026-12-18).
  const rules = [];
  for (const file of htmlFiles) {
    const name = path.relative(dist, file), content = await readFile(file, 'utf8');
    if (/roadmap/i.test(content)) rules.push(`${name}: roadmap`);
    if (!siteConfig.publicSource.on && /(?:^|\/)license\//.test(name) && !content.includes('<meta name="robots" content="noindex"')) rules.push(`${name}: missing noindex`);
    const frame = content.replace(/<main[\s\S]*<\/main>/, '');
    // The licence page names its own address (canonical, language switch).
    if (!siteConfig.publicSource.on && !/(?:^|\/)license\//.test(name) && /license\/|github\.com/.test(frame)) rules.push(`${name}: licence or repository in header or footer`);
    if (/updates\.bergwork\.app\/[a-z]+\/(?:test|stable)/.test(content)) rules.push(`${name}: direct link to the update server`);
    for (const [, product, platform] of content.matchAll(/href="(?:\/de)?\/download\/(projects|pdf|image)\/(windows|linux|deb|android|macos)"/g)) {
      if (!DOWNLOADS[product].platforms[platform]?.open) rules.push(`${name}: link to the closed package ${product}/${platform}`);
    }
  }
  record('Roadmap gone, licence switch, closed downloads', rules.length === 0, rules.length ? rules.join(', ') : 'as decided');

  // The legal notice has the contact address in the HTML itself, out of reach of Cloudflare's email obfuscation.
  const contact = `<!--email_off--><a href="mailto:${siteConfig.contactEmail}">${siteConfig.contactEmail}</a><!--/email_off-->`;
  const nameless = [];
  for (const name of ['legal/index.html', 'de/legal/index.html']) if (!(await readFile(path.join(dist, name), 'utf8')).includes(contact)) nameless.push(name);
  record('Contact address in the legal notice', nameless.length === 0, nameless.length ? `missing in ${nameless.join(', ')}` : siteConfig.contactEmail);

  // “For your IT” lists exactly the permissions the app asks for, with the reasons of the app.
  const app = path.join(root, '..', '..', 'apps', 'bergwork-projects', 'src');
  const asked = [...(/WORK_SCOPES = \[([^\]]*)\]/.exec(await readFile(path.join(app, 'graph', 'scopes.ts'), 'utf8'))?.[1] ?? '').matchAll(/"([\w.]+)"/g)].map((match) => match[1]);
  const reasons = await readFile(path.join(app, 'i18n', 'onboarding.ts'), 'utf8');
  const shown = JSON.parse(await readFile(path.join(root, 'content', 'permissions.json'), 'utf8')).flatMap((group) => group.scopes);
  const differences = [...asked.filter((name) => !shown.some((scope) => scope.name === name)), ...shown.filter((scope) => !asked.includes(scope.name)
    || ![scope.de, scope.en].every((text) => reasons.includes(`"scope.${scope.name}": ${JSON.stringify(text)}`))).map((scope) => scope.name)];
  record('Permissions as in the app', asked.length > 0 && differences.length === 0, differences.length ? `different: ${differences.join(', ')}` : `${shown.length} permissions`);

  const manifest = JSON.parse(await readFile(path.join(dist, 'manifest.webmanifest'), 'utf8'));
  record('Site manifest', !manifest.file_handlers && !manifest.share_target, 'no editor file or share handlers');
  const iconErrors = [];
  for (const icon of manifest.icons) {
    const target = localTarget(icon.src);
    if (!target || !existsSync(target)) { iconErrors.push(`missing ${icon.src}`); continue; }
    if (icon.type === 'image/png') {
      const dimensions = pngSize(await readFile(target));
      if (`${dimensions?.width}x${dimensions?.height}` !== icon.sizes) iconErrors.push(`${icon.src}: expected ${icon.sizes}, got ${dimensions?.width}x${dimensions?.height}`);
    }
  }
  record('Manifest and icon sizes', iconErrors.length === 0, iconErrors.length ? iconErrors.join(', ') : `${manifest.icons.length} icons verified`);

  const ogErrors = [];
  for (const name of ['og-bergwork', 'og-projects', 'og-pdf', 'og-image', 'og-bergwork-de', 'og-projects-de', 'og-pdf-de', 'og-image-de']) {
    const ogFile = (await filesBelow(path.join(dist, 'assets', 'img'), '.jpg')).find((file) => path.basename(file).startsWith(`${name}.`));
    const ogSize = ogFile ? jpegSize(await readFile(ogFile)) : null;
    if (ogSize?.width !== 1200 || ogSize?.height !== 630) ogErrors.push(`${name}: ${ogSize ? `${ogSize.width}×${ogSize.height}` : 'missing'}`);
  }
  record('Open Graph images', ogErrors.length === 0, ogErrors.length ? ogErrors.join(', ') : 'eight at 1200×630');

  const weightErrors = [];
  const sharedWeight = (await stat(cssFile)).size + (await Promise.all((await filesBelow(path.join(dist, 'assets', 'js'), '.js')).map((file) => stat(file)))).reduce((sum, info) => sum + info.size, 0);
  for (const file of htmlFiles) {
    const bytes = (await stat(file)).size + sharedWeight;
    if (bytes >= 150 * 1024) weightErrors.push(`${path.relative(dist, file)} ${Math.ceil(bytes / 1024)} KB`);
  }
  record('Page-weight budget', weightErrors.length === 0, weightErrors.length ? weightErrors.join(', ') : 'all pages below 150 KB excluding fonts, hero images and media');
}

// Product-page videos play once the service worker controls the page: the browser fetches video in byte ranges, and a
// worker that tries to cache the 206 answer fails the request (BW-WEB-4). Needs no axe-core, so it runs everywhere.
async function videoThroughServiceWorker() {
  if (!existsSync(playwrightPath)) {
    record('Video through the service worker', false, `Playwright not found at ${playwrightPath}`);
    return;
  }
  const { chromium } = await import(playwrightPath);
  const { server, url } = await startServer({ port: 0, quiet: true });
  let browser;
  try {
    browser = await chromium.launch(launchOptions);
    const context = await browser.newContext({ serviceWorkers: 'allow' });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.evaluate(() => navigator.serviceWorker.ready);
    const failed = [];
    const answered = [];
    page.on('requestfailed', (request) => { if (/\.mp4(\?|$)/.test(request.url())) failed.push(request.url()); });
    page.on('response', (response) => { if (/\.mp4(\?|$)/.test(response.url())) answered.push(response.status()); });
    await page.goto(`${url}/pdf/`, { waitUntil: 'networkidle' });
    const controlled = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));
    await page.locator('video').first().scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector('video').readyState >= HTMLMediaElement.HAVE_CURRENT_DATA, null, { timeout: 8000 });
    record('Video through the service worker', controlled && failed.length === 0 && answered.length > 0,
      `controlled=${controlled}, answered=${answered.join('/') || 'none'}, failed=${failed.length}`);
    await context.close();
  } catch (error) {
    record('Video through the service worker', false, error.stack || error.message);
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

// The Worker tests check the feeds and HTML. Also check that CSS honours its hidden states and
// that the real buttons, long names and digests fit on a phone, including during a staggered release.
async function downloadLayout(browser, url) {
  const page = await browser.newPage({ javaScriptEnabled: false, serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  const errors = [];
  try {
    for (const product of Object.keys(DOWNLOADS)) {
      const platforms = openPlatforms(product);
      for (const lang of ['en', 'de']) {
        const routePath = `${lang === 'de' ? '/de' : ''}/download/${product}/`;
        const html = await readFile(localTarget(routePath), 'utf8');
        for (const available of [platforms, platforms.slice(0, 1), []]) {
          const files = Object.fromEntries(available.map((key) => [key, {
            name: `bergwork-${product}_0.0.0${PACKAGES[key].ending || '-arm64.apk'}`,
            version: '0.0.0', sha256: 'a'.repeat(64), size: 125_000_000,
          }]));
          const release = { version: '0.0.0', date: '2026-12-26', files, notes: { en: '- Example', de: '- Beispiel' } };
          const body = injectRelease(showPackages(html, release), release, lang);
          await page.route(url + routePath, (route) => route.fulfill({ contentType: 'text/html', body }), { times: 1 });
          await page.goto(url + routePath);
          const links = await page.locator('.package a.button:visible').evaluateAll((buttons) => buttons.map((button) => button.pathname));
          if (links.join() !== available.map((key) => routePath + key).join()) errors.push(`${routePath} incorrect downloads for [${available}]`);
          if (await page.locator('.closed-note').isVisible() !== !available.length) errors.push(`${routePath} wrong fallback`);
          if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)) errors.push(`${routePath} overflow`);
        }
      }
    }
  } finally { await page.close(); }
  record('Downloads at 390px without JS', !errors.length, errors.length ? errors.join(', ') : 'both languages, all, partial and missing releases');
}

async function browserChecks() {
  if (!existsSync(playwrightPath)) {
    record('Browser gates', false, `Playwright not found at ${playwrightPath}`);
    return;
  }
  if (!existsSync(axePath)) {
    record('axe-core', false, `axe-core not found at ${axePath}`);
    return;
  }
  const { chromium } = await import(playwrightPath);
  const axeSource = await readFile(axePath, 'utf8');
  const { server, url } = await startServer({ port: 0, quiet: true });
  let browser;
  try {
    browser = await chromium.launch(launchOptions);
    const context = await browser.newContext({ serviceWorkers: 'allow' });
    const external = new Set();
    context.on('request', (request) => {
      try { if (new URL(request.url()).origin !== new URL(url).origin) external.add(request.url()); } catch {}
    });
    await context.addInitScript(() => {
      window.__shift = 0;
      new PerformanceObserver((list) => { for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__shift += entry.value; }).observe({ type: 'layout-shift', buffered: true });
      window.__cspViolations = [];
      window.addEventListener('securitypolicyviolation', (event) => window.__cspViolations.push(`${event.violatedDirective}: ${event.blockedURI}`));
    });

    const axeErrors = [];
    const shiftErrors = [];
    const scriptErrors = [];
    const overflowErrors = [];
    const typographyErrors = [];
    const displayCharacters = new Set();
    const cspErrors = [];
    const appearanceErrors = [];
    await rm(shots, { recursive: true, force: true });
    await mkdir(shots, { recursive: true });

    // The compact run visits one page at a time; every route gets every check.
    const queue = [...routes];
    const visit = async () => {
    const page = await context.newPage();
    page.on('pageerror', (error) => scriptErrors.push(`${page.url()}: ${error.message}`));
    for (let route = queue.shift(); route; route = queue.shift()) {
      const slug = route === '/' ? 'home' : route.replace(/^\//, '').replace(/\/$/, '').replace(/\.html$/, '') || 'home';
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ colorScheme: 'light' });
      await page.goto(`${url}${route}`, { waitUntil: 'networkidle' });
      const shift = await page.evaluate(() => window.__shift);
      if (shift > 0.02) shiftErrors.push(`${route}: ${shift.toFixed(3)}`);
      await page.evaluate(axeSource);
      const axeResult = await page.evaluate(async () => window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } }));
      if (axeResult.violations.length) axeErrors.push(`${route}: ${axeResult.violations.map((item) => `${item.id} (${item.nodes[0].target})`).join(', ')}`);
      await capture(page, `${slug}-1440`);
      // One appearance: a visitor whose system is set to dark sees the same page.
      const look = () => page.evaluate(() => ['body', 'h1', '.nav .btn', 'main > *'].map((selector) => { const style = getComputedStyle(document.querySelector(selector)); return `${style.color} ${style.backgroundColor} ${style.backgroundImage}`; }).join('|'));
      const bright = await look();
      await page.emulateMedia({ colorScheme: 'dark' });
      if (await look() !== bright) appearanceErrors.push(route);
      await page.emulateMedia({ colorScheme: 'light' });
      for (const width of [360, 390, 768, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        const overflow = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
        if (overflow > 1) overflowErrors.push(`${route} @ ${width}: ${overflow}px`);
        const typography = await page.evaluate(() => {
          const visible = (element) => {
            const style = getComputedStyle(element);
            const rect = element.getBoundingClientRect();
            return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
          };
          const wordSplits = [];
          const headingOverflow = [];
          const characters = [];
          const displayElements = [...document.querySelectorAll('*')].filter((element) => visible(element) && getComputedStyle(element).fontFamily.includes('League Spartan'));
          for (const element of displayElements) {
            // Only own text nodes use this font; the child may switch to the body font.
            for (const child of element.childNodes) if (child.nodeType === Node.TEXT_NODE) characters.push(...child.data);
            const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = walker.nextNode())) {
              for (const match of node.data.matchAll(/\S+/gu)) {
                const range = document.createRange();
                range.setStart(node, match.index);
                range.setEnd(node, match.index + match[0].length);
                const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
                if (rects.length > 1) wordSplits.push(`${element.tagName.toLowerCase()} “${match[0]}”`);
              }
            }
          }
          for (const heading of document.querySelectorAll('h1, h2, h3')) {
            if (!visible(heading)) continue;
            const parent = heading.parentElement;
            const parentRect = parent.getBoundingClientRect();
            const parentStyle = getComputedStyle(parent);
            const left = parentRect.left + parseFloat(parentStyle.paddingLeft || '0');
            const right = parentRect.right - parseFloat(parentStyle.paddingRight || '0');
            const range = document.createRange();
            range.selectNodeContents(heading);
            const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
            // Permit side bearings, but not a title wider than its container.
            if (heading.scrollWidth > heading.clientWidth + 2 || rects.some((rect) => rect.left < left - 8 || rect.right > right + 8)) {
              headingOverflow.push(`${heading.tagName.toLowerCase()} “${(heading.innerText || '').trim()}”`);
            }
          }
          return { wordSplits: [...new Set(wordSplits)], headingOverflow: [...new Set(headingOverflow)], characters };
        });
        for (const character of typography.characters) displayCharacters.add(character);
        if (typography.wordSplits.length) typographyErrors.push(`${route} @ ${width} split: ${typography.wordSplits.join(', ')}`);
        if (typography.headingOverflow.length) typographyErrors.push(`${route} @ ${width} overflow: ${typography.headingOverflow.join(', ')}`);
      }
      await page.setViewportSize({ width: 360, height: 800 });
      await capture(page, `${slug}-360`);
      const violations = await page.evaluate(() => window.__cspViolations || []);
      if (violations.length) cspErrors.push(`${route}: ${violations.join(', ')}`);
    }
    await page.close();
    };
    await Promise.all(Array.from({ length: compact ? 1 : 3 }, visit));
    const page = await context.newPage();
    record('Layout shift', shiftErrors.length === 0, shiftErrors.length ? shiftErrors.join(', ') : `${routes.length} pages at 1440 stay below 0.02`);
    record('Script errors', scriptErrors.length === 0, scriptErrors.length ? scriptErrors.slice(0, 5).join(' | ') : 'none');

    // The Projects window on the home page: put together, every tab answers a click and shows its own picture.
    await page.goto(`${url}/`, { waitUntil: 'networkidle' });
    const tabErrors = [];
    try {
      const ids = ['files', 'mail', 'tasks', 'chat', 'calendar'];
      for (const id of ids) {
        const tab = page.locator(`.tabs [data-tab="${id}"]`);
        await tab.click({ timeout: 3000 });
        const picture = page.locator(`.sample [data-id="${id}"] img`);
        if (!await picture.isVisible() || await tab.getAttribute('aria-pressed') !== 'true') tabErrors.push(`${id} not selected`);
        await picture.evaluate((img) => img.decode());
      }
      await page.locator('.sample').press('Enter');
      if (await page.locator('.hot').count() !== ids.length) tabErrors.push('Missing tabs on full window');
      await page.waitForFunction(() => document.querySelector('#pstack').classList.contains('flat') === false, null, { timeout: 8000 });
      await page.locator('#pflat').click();
      await page.locator('#prig').evaluate((rig) => Promise.all(rig.getAnimations().map((effect) => effect.finished)));
      if (await page.locator('.pane.base img.on').getAttribute('data-t') !== 'calendar') tabErrors.push('Switching views lost the selected tab');
      for (const id of ids) {
        await page.locator(`.hot[data-t="${id}"]`).click({ timeout: 3000 });
        const shown = await page.locator('.pane.base img.on').evaluate(async (picture) => {
          await picture.decode();
          return picture.naturalWidth > 1 ? picture.dataset.t : `${picture.dataset.t} not loaded`;
        });
        if (shown !== id) tabErrors.push(`${id} shows ${shown}`);
      }
      await page.keyboard.press('Escape');
      if (!await page.locator('.sample:focus').count()) tabErrors.push('Focus lost on closing the model');
      for (const id of ['projects', 'pdf', 'image']) {
        await page.locator(`#${id} [data-open="${id}-take"]`).press('Enter');
        if (!await page.locator(`#${id}-take[open] video`).isVisible()) tabErrors.push(`${id} video did not open`);
        await page.keyboard.press('Escape');
      }
      if (existsSync(path.join(dist, 'demo', 'projects', 'index.html'))) {
        await page.locator('.hero [data-open="live"]').click();
        await page.frameLocator('#liveframe').locator('[role=tab]').first().waitFor({ state: 'visible', timeout: 15000 });
        await page.locator('#live [data-close]').click();
      }
    } catch (error) { tabErrors.push(error.message.split('\n')[0]); }
    record('Projects tabs, model, demo and recordings', tabErrors.length === 0, tabErrors.length ? tabErrors.join(', ') : 'all five tabs and dialogs work');

    // No dark rules, sources or files, neither in the pages nor in their styles and scripts (decision of 2026-12-26).
    for (const file of (await filesBelow(dist)).filter((name) => !name.startsWith(path.join(dist, 'demo') + path.sep))) {
      if (/-dark\./.test(path.basename(file))) appearanceErrors.push(path.relative(dist, file));
      else if (/\.(?:html|css|js)$/.test(file) && /prefers-color-scheme|light dark/.test(await readFile(file, 'utf8'))) appearanceErrors.push(`${path.relative(dist, file)}: colour scheme`);
    }
    record('One appearance', appearanceErrors.length === 0, appearanceErrors.length ? appearanceErrors.join(', ') : `${routes.length} pages look the same on a dark system, no dark files`);

    // The stage: moves on its own, stops with the button of the Projects recording, and stands still under reduced motion.
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(`${url}/`, { waitUntil: 'networkidle' });
    const moving = () => page.evaluate(() => document.querySelector('.hero').getAnimations({ subtree: true }).filter((effect) => effect.playState === 'running' && effect.effect.getTiming().iterations === Infinity).length);
    const before = await moving();
    await page.locator('.hold').click();
    await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    await page.waitForFunction(() => !document.querySelector('.hero').classList.contains('away'));
    const held = await moving();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.reload({ waitUntil: 'networkidle' });
    const still = await page.evaluate(() => document.querySelector('.hero').getAnimations({ subtree: true }).length);
    record('Stage motion', before > 0 && held === 0 && still === 0 && await page.locator('.hold').isHidden(), `moving=${before}, held=${held}, reduced motion=${still}`);
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    // Without JavaScript: headline, navigation, the stills of the takes and the way to the downloads are there.
    const plain = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1440, height: 900 } });
    const plainPage = await plain.newPage();
    const plainErrors = [];
    for (const route of ['/', '/projects/', '/pdf/', '/image/', '/download/', '/download/pdf/', '/de/']) {
      await plainPage.goto(`${url}${route}`, { waitUntil: 'load' });
      if (!(await plainPage.locator('h1').first().isVisible())) plainErrors.push(`${route}: no headline`);
      if (!(await plainPage.locator('.nav a[href*="/download/"]').first().isVisible())) plainErrors.push(`${route}: no way to the downloads`);
      if ((await plainPage.locator('.clip').count()) !== (await plainPage.locator('.clip .still img').count())) plainErrors.push(`${route}: a take without its still`);
    }
    await plain.close();
    record('Without JavaScript', plainErrors.length === 0, plainErrors.length ? plainErrors.join(', ') : 'headline, navigation, stills and downloads');
    record('axe-core WCAG 2.2 AA', axeErrors.length === 0, axeErrors.length ? axeErrors.join(' | ') : `${routes.length} pages`);
    record('Horizontal overflow', overflowErrors.length === 0, overflowErrors.length ? overflowErrors.join(' | ') : `${routes.length} pages at 360/390/768/1440`);
    record('Display typography layout', typographyErrors.length === 0, typographyErrors.length ? typographyErrors.join(' | ') : 'no split display words or overflowing headings at 360/390/768/1440');
    // Check every glyph the headings and the wordmark use, including numerals.
    // FONTTOOLS_PYTHON names a Python with fontTools and brotli (default python3).
    const missingGlyphs = [];
    const script = "import json,sys; from fontTools.ttLib import TTFont; f=TTFont(sys.argv[1]); cmap={c for t in f['cmap'].tables for c in t.cmap}; chars=json.loads(sys.argv[2]); print(json.dumps([c for c in chars if not c.isspace() and ord(c) not in cmap]))";
    if (displayCharacters.size === 0) missingGlyphs.push('No League Spartan characters on any page');
    else {
      const file = 'LeagueSpartan-800.woff2';
      try {
        const missing = JSON.parse(execFileSync(process.env.FONTTOOLS_PYTHON ?? 'python3', ['-c', script, path.join(root, 'src', 'assets', 'fonts', file), JSON.stringify([...displayCharacters])], { encoding: 'utf8' }));
        missingGlyphs.push(...missing.map((character) => `${character} (${file})`));
      } catch (error) {
        missingGlyphs.push(`font cmap check failed for ${file}: ${error.message}`);
      }
    }
    record('Display font character coverage', missingGlyphs.length === 0, missingGlyphs.length ? `missing: ${[...new Set(missingGlyphs)].join(' ')}` : `${displayCharacters.size} League Spartan characters covered`);
    record('CSP violations', cspErrors.length === 0, cspErrors.length ? cspErrors.join(' | ') : 'none');
    record('No external requests', external.size === 0, external.size ? [...external].join(', ') : 'local origin only');

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.keyboard.press('Tab');
    const firstFocus = await page.evaluate(() => document.activeElement?.classList.contains('skip-link'));
    const focusOutline = await page.evaluate(() => {
      const style = getComputedStyle(document.activeElement);
      return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) };
    });
    await page.keyboard.press('Tab');
    const secondFocus = await page.evaluate(() => document.activeElement?.closest('.site-header') !== null);
    record('Keyboard and focus', firstFocus && secondFocus && focusOutline.style !== 'none' && focusOutline.width >= 2, `skip first=${firstFocus}, header second=${secondFocus}, outline=${focusOutline.style} ${focusOutline.width}px`);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const transition = await page.locator('.button, .btn').first().evaluate((element) => getComputedStyle(element).transitionDuration);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.sample').press('Enter');
    const model = await page.locator('#model').evaluate((dialog) => ({
      active: dialog.open && dialog.contains(document.activeElement),
      overflow: dialog.scrollWidth - dialog.clientWidth,
      animations: dialog.getAnimations({ subtree: true }).length,
    }));
    await page.keyboard.press('Escape');
    record('Mobile model', model.active && model.overflow <= 1, `focus=${model.active}, horizontal overflow=${model.overflow}px`);
    record('Reduced motion', transition.split(',').every((value) => value.trim() === '0s') && !model.animations, `CTA transition-duration: ${transition}, model animations: ${model.animations}`);

    await page.setViewportSize({ width: 1440, height: 900 });

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.goto(`${url}/pdf/`, { waitUntil: 'networkidle' });
    await context.setOffline(true);
    let offlineHome = false;
    let offlineInner = false;
    try { await page.goto(url, { waitUntil: 'domcontentloaded' }); offlineHome = await page.locator('h1').count() > 0; } catch {}
    try { await page.goto(`${url}/pdf/`, { waitUntil: 'domcontentloaded' }); offlineInner = await page.locator('h1').count() > 0; } catch {}
    await context.setOffline(false);
    record('Service worker offline reload', offlineHome && offlineInner, `home=${offlineHome}, /pdf/=${offlineInner}`);
    record('Responsive screenshots', true, `${routes.length * 2} files in sites/bergwork/.check-out/`);
    await context.close();
    await downloadLayout(browser, url);
  } catch (error) {
    record('Browser gates', false, error.stack || error.message);
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

await staticChecks();
await videoThroughServiceWorker();
await browserChecks();

console.log('\nGate results');
for (const result of results) console.log(`${result.passed ? 'PASS' : 'FAIL'}\t${result.gate}\t${result.detail}`);
if (failures.length) {
  console.error(`\n${failures.length} gate(s) failed.`);
  process.exitCode = 1;
}
