import { test, expect } from '@playwright/test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Legal pages (imprint, privacy policy, terms) in English and German: language switch, hreflang pairs, current law, and a
// privacy policy that names every third-party host the code connects to. Plus the ⋯ menu's outbound links.

const site = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const repo = join(site, '..', '..');

const PAGES = [
  { en: '/legal/imprint', de: '/de/legal/imprint', h1: { en: 'Imprint', de: 'Impressum' } },
  { en: '/legal/privacy', de: '/de/legal/privacy', h1: { en: 'Privacy Policy', de: 'Datenschutzerklärung' } },
  { en: '/legal/tos', de: '/de/legal/tos', h1: { en: 'Terms of Service', de: 'Nutzungsbedingungen' } },
];

// Hosts in code that are links or placeholders, not connections the browser makes on its own.
const NOT_CONNECTIONS = new Set(['fernwork.net', 'schema.org', 'example.com', 'fernwork-model-cache.invalid', 'bergwork.app', 'projects.example.invalid', 'github.com',
  'openfreemap.org', 'openmaptiles.org', 'www.openstreetmap.org', 'versatiles.org', 'docs.versatiles.org', 'mapterhorn.com']);

function runtimeHosts() {
  const hosts = new Set<string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) { if (!['vendor', 'node_modules', 'gallery', 'test', '__tests__'].includes(name)) walk(path); }
      else if (/\.(m?js|jsx|tsx?)$/.test(name) && !/\.(test|spec)\./.test(name)) {
        const code = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n');
        for (const m of code.matchAll(/['"`]https:\/\/([a-z0-9.-]+)/gi)) hosts.add(m[1].toLowerCase());
      }
    }
  };
  for (const dir of ['sites/fernwork/tools/js', 'sites/fernwork/assets', 'packages/pdf-editor/src', 'packages/image-editor/src', 'packages/web-kit/src']) walk(join(repo, dir));
  return [...hosts].filter((h) => !NOT_CONNECTIONS.has(h)).sort();
}

test('the privacy policy names every third-party host the code connects to', { tag: '@critical' }, () => {
  const hosts = runtimeHosts();
  expect(hosts).toEqual(expect.arrayContaining(['tiles.openfreemap.org', 'tiles.versatiles.org', 'cdn.jsdelivr.net', 'epsg.io', 'huggingface.co', 'updates.bergwork.app']));
  for (const file of ['legal/privacy.html', 'de/legal/privacy.html']) {
    const text = readFileSync(join(site, file), 'utf8');
    const missing = hosts.filter((h) => !text.includes(h));
    expect(missing, `${file} does not name ${missing.join(', ')}`).toEqual([]);
    expect(text).toContain('Cloudflare');
    expect(text).not.toMatch(/PPTXjs|unpkg/);
  }
});

test('the imprint cites current law (DDG, MStV), not the repealed TMG or the closed ODR platform', () => {
  for (const file of ['legal/imprint.html', 'de/legal/imprint.html']) {
    const text = readFileSync(join(site, file), 'utf8');
    expect(text).toContain('§ 5 DDG');
    expect(text).toMatch(/§ 18 (\(2\)|Abs\. 2) MStV/);
    expect(text).not.toMatch(/TMG|RStV|ec\.europa\.eu\/consumers\/odr/);
  }
});

// An imprint without a way to write to is a legal problem, so the address has to be there in the HTML itself: visible,
// a working link, the one the enterprise request writes to. `email_off` keeps Cloudflare's email obfuscation away from it
// (that would show "[email protected]" to everyone without JavaScript); it is off for the zone today.
test('the imprint names the contact address without JavaScript', { tag: '@critical' }, async ({ browser, baseURL }) => {
  const contact = /export const CONTACT = '([^']+)'/.exec(readFileSync(join(site, 'assets/kit/enterprise.js'), 'utf8'))![1];
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL });
  const page = await context.newPage();
  for (const path of ['/legal/imprint', '/de/legal/imprint']) {
    await page.goto(path);
    const link = page.locator(`main a[href="mailto:${contact}"]`).first();
    await expect(link, path).toBeVisible();
    await expect(link, path).toHaveText(contact);
    expect(readFileSync(join(site, `${path.slice(1)}.html`), 'utf8')).toMatch(new RegExp(`<!--email_off--><a href="mailto:${contact}">${contact}</a><!--/email_off-->`));
  }
  await context.close();
});

for (const page of PAGES) {
  for (const lang of ['en', 'de'] as const) {
    const other = lang === 'en' ? 'de' : 'en';
    test(`${page[lang]} declares its language, both hreflang versions and switches to ${other}`, async ({ page: p }) => {
      await p.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
      await p.goto(page[lang]);
      await expect(p.locator('html')).toHaveAttribute('lang', lang);
      await expect(p.locator('h1')).toHaveText(page.h1[lang]);
      await expect(p.locator('link[rel="canonical"]')).toHaveAttribute('href', `https://fernwork.net${page[lang]}`);
      await expect(p.locator('meta[property="og:locale"]')).toHaveAttribute('content', lang === 'de' ? 'de_DE' : 'en_US');
      for (const [hreflang, path] of [['en', page.en], ['de', page.de], ['x-default', page.en]]) {
        await expect(p.locator(`link[rel="alternate"][hreflang="${hreflang}"]`)).toHaveAttribute('href', `https://fernwork.net${path}`);
      }
      // The ⋯ menu keeps the reader in the page's language.
      await p.locator('#fw-more').click();
      const menu = p.getByRole('menu', { name: 'Settings and more' });
      await expect(menu.getByRole('menuitem', { name: 'Privacy policy' })).toHaveAttribute('href', new RegExp(`${lang === 'de' ? '/de' : ''}/legal/privacy$`));
      await expect(menu.getByRole('menuitem', { name: 'Terms of service' })).toHaveAttribute('href', new RegExp(`${lang === 'de' ? '/de' : ''}/legal/tos$`));
      await p.keyboard.press('Escape');
      const switcher = p.locator('.legal-lang');
      await expect(switcher.locator('[aria-current="page"]')).toHaveAttribute('hreflang', lang);
      await switcher.locator(`a[hreflang="${other}"]`).click();
      await expect(p).toHaveURL(new RegExp(`${page[other].replace(/\//g, '\\/')}$`));
      await expect(p.locator('html')).toHaveAttribute('lang', other);
      await expect(p.locator('h1')).toHaveText(page.h1[other]);
    });
  }
}

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  for (const path of PAGES.flatMap((pg) => [pg.en, pg.de])) {
    test(`${path} fits the phone and the language switch is a touch target`, async ({ page }) => {
      await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
      await page.goto(path);
      await expect(page.locator('h1')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      for (const box of await page.locator('.legal-lang a').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) {
        expect(box).toBeGreaterThanOrEqual(44);
      }
    });
  }
});

test('the ⋯ menu links to berg:work and Projekte instead of Paper2Form', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await page.goto('/');
  await page.locator('#fw-more').click();
  const menu = page.getByRole('menu', { name: 'Settings and more' });
  await expect(menu).toBeVisible();
  await expect(menu).not.toContainText('Paper2Form');
  for (const href of ['https://bergwork.app/', 'https://projects.example.invalid/']) {
    const link = menu.locator(`a[href="${href}"]`);
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener');
  }
});

test('the footer of the home page links to the source code', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await page.goto('/');
  const link = page.locator('.fw-footer').getByRole('link', { name: 'Source code' });
  await expect(link).toHaveAttribute('href', 'https://github.com/bergwork-app/bergwork');
  await expect(link).toHaveAttribute('rel', 'noopener');
  await expect(page.locator('.fw-footer')).not.toContainText(/open.source/i);
});
