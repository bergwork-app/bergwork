import { expect, test, type Page } from '@playwright/test';
import { cssVar, expectNoProductName, quietStart } from './enterprise-helpers';

// A company subdomain (FW-ENT-1): `<slug>.fernwork.net` loads tenants/<slug>.json and shows the site in that design
// from the first painted frame (no Fernwork green or name flashing up); an unknown slug is the normal site. The colours
// apply as the tenant's `scheme` says: `fill-text` (default) both bars in the primary colour with the secondary colour as
// text and icons, `two-bars` the title bar primary and the side bar secondary. The tools never take the company's
// colours (Welle 17).
// The host is overridden in the page (window.__fwHostOverride), as DNS for *.fernwork.net does not exist yet.

const bg = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => getComputedStyle(el).backgroundColor);
const fg = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => getComputedStyle(el).color);
// tenants/demo.json: #8b1e2d / #4b5563, no scheme (fill-text). The grey is lightened to read on the red (unit test
// tenant-contrast: same hue, ≥ 4.5:1).
const RED = 'rgb(139, 30, 45)'; const GREY = 'rgb(75, 85, 99)'; const GREY_TEXT = 'rgb(173, 185, 201)';
/** Title bar and side bar: background, text/icon colour. */
async function bars(page: Page) {
  const rail = await page.locator('.fw-rail').count(); // tools only; the start page has none
  return {
    bar: await bg(page, '.fw-appbar'), barText: await fg(page, '.fw-brand'), barIcon: await fg(page, '#fw-more'),
    rail: rail ? await bg(page, '.fw-rail') : null, railIcon: rail ? await fg(page, '.fw-rail__item:not(.is-active)') : null,
  };
}

async function asHost(page: Page, host: string) {
  await page.addInitScript((h) => { (window as unknown as { __fwHostOverride: string }).__fwHostOverride = h; }, host);
}

/** Records, every frame until the brand is in place, whether the page was visible while still looking like Fernwork. */
async function recordFrames(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __frames: { visible: boolean; fernwork: boolean }[] };
    w.__frames = [];
    const tick = () => {
      const root = document.documentElement;
      const visible = !root.classList.contains('fw-tenant-loading') && !!document.body;
      const accent = getComputedStyle(root).getPropertyValue('--brand-fill').trim().toLowerCase();
      const word = document.querySelector('.fw-brand__word')?.textContent || '';
      w.__frames.push({ visible, fernwork: accent === '#3f3f46' || /fernwork/i.test(word) });
      if (w.__frames.length < 600 && !/Demo Corp/.test(word)) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
/** Frames shown while the page still looked like Fernwork; also checks the recorder saw the page appear. */
async function badFrames(page: Page) {
  const frames = await page.evaluate(() => (window as unknown as { __frames: { visible: boolean; fernwork: boolean }[] }).__frames);
  expect(frames.length, 'frames recorded').toBeGreaterThan(0);
  expect(frames.some((f) => f.visible), 'the recorder saw the page appear').toBe(true);
  return frames.filter((f) => f.visible && f.fernwork).length;
}

test('demo.fernwork.net shows Demo Corp from the first frame, first visit and from the cache', async ({ page }) => {
  await quietStart(page);
  await asHost(page, 'demo.fernwork.net');
  await recordFrames(page);
  for (const visit of ['first visit', 'cached']) {
    await page.goto('/');
    await expect(page.locator('.fw-brand__word'), visit).toHaveText('Demo Corp');
    expect(await cssVar(page, '--brand-fill'), visit).toBe('#8b1e2d');
    expect(await bars(page), `${visit}: title bar primary, text and icons secondary`)
      .toEqual({ bar: RED, barText: GREY_TEXT, barIcon: GREY_TEXT, rail: null, railIcon: null });
    expect(await badFrames(page), `${visit}: frames showing Fernwork`).toBe(0);
    await expect(page.locator('html')).not.toHaveClass(/fw-tenant-loading/);
    await expect(page.locator('.fw-brand__mark img')).toHaveAttribute('src', /tenants\/demo\.svg$/);
    // A company site sells nothing: no "For enterprise", no preview banner.
    await expect(page.locator('#fw-enterprise')).toHaveCount(0);
    await expect(page.locator('#fw-tenant-banner')).toHaveCount(0);
    await expectNoProductName(page, `home (${visit})`);
  }
  expect(await page.evaluate(() => !!localStorage.getItem('fw:tenant:demo'))).toBe(true);
  // The ⋯ menu offers no other products on a company site.
  await page.locator('#fw-more').click();
  await expect(page.getByRole('menuitem', { name: 'Imprint' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /Paper2Form/ })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: /berg:work|Projekte/ })).toHaveCount(0);
  await page.keyboard.press('Escape');

  for (const path of ['/tools/pdf-tools', '/tools/image-tools', '/tools/heic-to-jpg']) {
    await page.goto(path);
    await expect(page.locator('.fw-brand__word'), path).toHaveText('Demo Corp');
    expect(await badFrames(page), `${path}: frames showing Fernwork`).toBe(0);
    if (path !== '/tools/pdf-tools') { // the PDF editor has no side bar
      expect(await bars(page), path).toEqual({ bar: RED, barText: GREY_TEXT, barIcon: GREY_TEXT, rail: RED, railIcon: GREY_TEXT });
    }
    await expectNoProductName(page, path);
  }
  await page.goto('/legal/privacy');
  await expect(page.locator('.legal-doc')).toContainText('powered by Fernwork');
});

test('dark mode on a tenant uses the computed dark variants; the bars keep the brand colours', async ({ page }) => {
  await quietStart(page, 'dark');
  await asHost(page, 'demo.fernwork.net');
  await page.goto('/');
  await expect(page.locator('.fw-brand__word')).toHaveText('Demo Corp');
  const fill = await cssVar(page, '--brand-fill');
  expect(fill).not.toBe('#8b1e2d'); // lightened to stand out from the near-black page
  expect(fill).not.toBe('#3f3f46');
  await page.goto('/tools/text-tools');
  await expect(page.locator('.fw-brand__word')).toHaveText('Demo Corp');
  expect(await bars(page)).toEqual({ bar: RED, barText: GREY_TEXT, barIcon: GREY_TEXT, rail: RED, railIcon: GREY_TEXT });
});

test('scheme "two-bars" in the tenant JSON: title bar primary, side bar secondary, white text on both', async ({ page }) => {
  await quietStart(page);
  await page.route('**/tenants/demo.json', (route) => route.fulfill({ contentType: 'application/json',
    body: JSON.stringify({ name: 'Demo Corp', logo: 'demo.svg', primary: '#8b1e2d', secondary: '#4b5563', scheme: 'two-bars' }) }));
  await page.goto('/tools/text-tools?tenant=demo');
  await expect(page.locator('.fw-brand__word')).toHaveText('Demo Corp');
  // Idle rail icons are the muted white (≥ 4.5:1 on the grey); the active entry's marker is white.
  expect(await bars(page)).toEqual({ bar: RED, barText: 'rgb(255, 255, 255)', barIcon: 'rgb(223, 192, 196)', rail: GREY, railIcon: 'rgb(205, 207, 211)' });
  expect(await page.locator('.fw-rail__item.is-active').evaluate((el) => getComputedStyle(el, '::before').backgroundColor)).toBe('rgb(255, 255, 255)');
});

// Rückmeldung 2026-11-14: in a company design the company colour reached the tools (the preview overwrote --accent-* on the
// whole page). Tools keep their own accent; the company colours are on the title bar, the side bar and the start page.
for (const theme of ['light', 'dark'] as const) {
  test(`a tool on a tenant site shows no company colour (${theme})`, { tag: '@critical' }, async ({ page }) => {
    await quietStart(page, theme);
    await asHost(page, 'demo.fernwork.net');
    await page.goto('/tools/text-tools');
    await expect(page.locator('.fw-brand__word')).toHaveText('Demo Corp');
    expect(await bg(page, '.fw-appbar')).toBe(RED);
    expect(await bg(page, '.fw-rail')).toBe(RED);
    await expect(page.locator('.fw-rail__item.is-active')).toHaveCount(1);
    // Every coloured brand token of this design (fills, text, tints), as the browser computes them.
    const brand = await page.evaluate(() => {
      const probe = document.createElement('i'); document.body.append(probe);
      const names = [...new Set([...document.querySelectorAll('style')].flatMap((s) => [...(s.textContent || '').matchAll(/(--brand-[\w-]+):/g)].map((m) => m[1])))];
      const out = names.map((n) => { probe.style.color = `var(${n})`; return getComputedStyle(probe).color; });
      probe.remove();
      // Keep coloured values only (white, black and greys are not the company's).
      return [...new Set(out)].filter((c) => { const [r, g, b] = (c.match(/[\d.]+/g) || []).map(Number); return Math.max(r, g, b) - Math.min(r, g, b) > 24; });
    });
    expect(brand).toContain('rgb(139, 30, 45)');
    const tool = await page.evaluate(() => [...document.querySelectorAll('main *')].filter((el) => !el.closest('.fw-appbar, .fw-rail'))
      .flatMap((el) => { const cs = getComputedStyle(el); return [cs.backgroundColor, cs.color, cs.borderTopColor, cs.outlineColor]; }));
    expect(tool.length).toBeGreaterThan(50);
    expect(tool.filter((c) => brand.includes(c)), 'company colours inside the tool').toEqual([]);
    const primary = page.locator('main .btn-primary, main .fw-btn--primary').first();
    if (await primary.count()) expect(brand).not.toContain(await primary.evaluate((el) => getComputedStyle(el).backgroundColor));
  });
}

test('Fernwork itself keeps its look: neutral title bar and side bar, Graphit marks (no green)', async ({ page }) => {
  await quietStart(page);
  await page.goto('/tools/text-tools');
  await expect(page.locator('.fw-brand__word')).toHaveText('Fernwork');
  expect(await bg(page, '.fw-appbar')).toBe('rgb(255, 255, 255)');
  expect(await bg(page, '.fw-rail')).toBe('rgb(255, 255, 255)');
  expect(await cssVar(page, '--brand-fill')).toBe('#3f3f46');
  expect(await page.locator('.fw-rail__item.is-active').evaluate((el) => getComputedStyle(el, '::before').backgroundColor)).toBe('rgb(63, 63, 70)');
  expect(await page.locator('.fw-brand__word').evaluate((el) => getComputedStyle(el).color)).toBe('rgb(17, 17, 17)');
});

test('an unknown slug is the normal site', async ({ page }) => {
  await quietStart(page);
  await asHost(page, 'nosuchcompany.fernwork.net');
  await page.goto('/');
  await expect(page.locator('.fw-brand__word')).toHaveText('Fernwork');
  await expect(page.locator('html')).not.toHaveClass(/fw-tenant-loading/);
  expect(await cssVar(page, '--brand-fill')).toBe('#3f3f46');
  expect(await bg(page, '.fw-appbar')).toBe('rgb(255, 255, 255)');
  await expect(page.locator('#fw-enterprise')).toBeVisible();
});

test('?tenant=demo works on a local dev server', async ({ page }) => {
  await quietStart(page);
  await page.goto('/?tenant=demo');
  await expect(page.locator('.fw-brand__word')).toHaveText('Demo Corp');
  expect(await cssVar(page, '--brand-fill')).toBe('#8b1e2d');
  expect(await bg(page, '.fw-appbar')).toBe(RED);
});
