import { devices, expect, test, type Frame, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FIXTURES, REPO_ROOT } from './util';
import { cssVar, productMentions, quietStart } from './enterprise-helpers';

// "For enterprise" (FW-ENT-1, Welle 17): a company enters name, logo, a primary and a secondary colour and how they
// apply ("Fill + text", the default: both bars primary, text and icons secondary; "Two bars": title bar primary, side
// bar secondary) and sees its design in a live preview inside the dialog: the real site in an <iframe>, start page or a
// tool, light or dark. The page behind the dialog never changes (2026-11-14, Florian: the old dialog re-coloured the
// whole site, the company colour reached the tools). Colours can be taken from the logo; the preview downloads as PNG.

const LOGO = resolve(REPO_ROOT, 'tenants', 'demo.svg');
const BLUE_YELLOW = resolve(FIXTURES, 'logo-blue-yellow.svg');
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
const fg = (f: Frame | Page, sel: string) => f.locator(sel).first().evaluate((el) => getComputedStyle(el).color);
/** Title bar and side bar (tools only; the start page has none) of a preview frame: background, text, icons. */
async function bars(f: Frame) {
  const rail = await f.locator('.fw-rail').count();
  return {
    bar: await bg(f, '.fw-appbar'), barText: await fg(f, '.fw-brand'),
    rail: rail ? await bg(f, '.fw-rail') : null, railIcon: rail ? await fg(f, '.fw-rail__item:not(.is-active)') : null,
  };
}

/** The readability notes: a small button in the form, the text in a popover (Rückmeldung 2026-11-14: not a big box). */
async function notes(dlg: Locator) {
  const btn = dlg.locator('[data-notes]');
  await expect(btn).toBeVisible();
  await expect(btn).toHaveText('Adjusted for readability');
  if (await btn.getAttribute('aria-expanded') !== 'true') await btn.click();
  const pop = dlg.locator('.fw-enterprise__notes-pop');
  await expect(pop).toBeVisible();
  return pop;
}
async function openDialog(page: Page) {
  await page.locator('#fw-enterprise').click();
  const dlg = page.getByRole('dialog', { name: 'For enterprise' });
  await expect(dlg).toBeVisible();
  return dlg;
}
async function fillDesign(page: Page, { name, primary, secondary }: { name: string; primary: string; secondary: string }) {
  const dlg = await openDialog(page);
  await dlg.getByLabel('Company name').fill(name);
  await dlg.locator('#fw-ent-primary').fill(primary);
  await dlg.locator('#fw-ent-secondary').fill(secondary);
  return dlg;
}
/** The preview frame of one page ('home' | 'tool'), once it shows `name`. */
async function previewFrame(page: Page, which: 'home' | 'tool', name: string): Promise<Frame> {
  const el = page.locator(`iframe.fw-enterprise__frame[data-page="${which}"]`);
  await expect(el).toHaveClass(/is-ready/);
  const frame = (await el.elementHandle())!.contentFrame();
  const f = (await frame)!;
  await expect(f.locator('.fw-brand__word')).toHaveText(name);
  return f;
}
const bg = (f: Frame | Page, sel: string) => f.locator(sel).first().evaluate((el) => getComputedStyle(el).backgroundColor);
/** WCAG contrast of an element's text colour against the background of `bgSel` (an ancestor bar). */
async function contrastOn(f: Frame, sel: string, bgSel: string) {
  return f.locator(sel).first().evaluate((el, b) => {
    const rgbOf = (c: string) => (c.match(/[\d.]+/g) || []).slice(0, 3).map(Number).map((v) => v / 255);
    const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const lum = (c: string) => { const [r, g, bl] = rgbOf(c).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * bl; };
    const x = lum(getComputedStyle(el).color); const y = lum(getComputedStyle(el.closest(b)!).backgroundColor);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }, bgSel);
}
/** What a visitor of the real page sees: tokens on :root, names, the bars, any company-design marks. */
async function realPage(page: Page) {
  return {
    brand: await cssVar(page, '--brand-fill'), accent: await cssVar(page, '--accent-fill'),
    bar: await bg(page, '.fw-appbar'),
    word: await page.locator('.fw-brand__word').textContent(), title: await page.title(),
    tenant: await page.evaluate(() => document.documentElement.dataset.tenant ?? null),
    style: await page.locator('#fw-tenant-style').count(), banner: await page.locator('#fw-tenant-banner').count(),
    theme: await page.evaluate(() => document.documentElement.dataset.theme),
    // The home page may still add Fernwork text after the first look (more mentions, never fewer); a rename would drop
    // them to none, so only "still mentions the product" is compared (2026-11-14: 5 → 6 under load).
    mentions: (await productMentions(page)).length > 0,
  };
}

test('typing in the dialog themes only the preview; the real page stays as it is', { tag: '@critical' }, async ({ page }) => {
  await quietStart(page);
  await page.goto('/');
  await expect(page.locator('.fw-brand__word')).toHaveText('Fernwork');
  const before = await realPage(page);
  expect(before.brand).toBe('#3f3f46');
  expect(before.mentions).toBe(true);

  const dlg = await fillDesign(page, { name: 'Acme Red', primary: '#8b1e2d', secondary: '#4b5563' });
  await dlg.locator('input[type=file]').setInputFiles(LOGO);
  await expect(dlg.locator('.fw-enterprise__logo-box img')).toBeVisible();
  // The colours stay what the person typed: a logo only suggests colours until they are set.
  await expect(dlg.locator('#fw-ent-primary')).toHaveValue('#8b1e2d');

  const home = await previewFrame(page, 'home', 'Acme Red');
  // Default "Fill + text": both bars red, text and icons in the grey (lightened to read on red, hue kept).
  await expect(dlg.getByRole('radio', { name: 'Fill + text' })).toHaveAttribute('aria-checked', 'true');
  await expect(dlg.locator('[data-where="secondary"]')).toHaveText('text and icons on them');
  await expect(await notes(dlg)).toContainText('Text and icons on the bars use #adb9c9');
  await page.keyboard.press('Escape');
  await expect(dlg.locator('.fw-enterprise__notes-pop')).toHaveCount(0);
  await expect(dlg).toBeVisible();
  // The logo sits on the bar as it is: no plate, no frame (Rückmeldung 2026-11-14).
  expect(await home.locator('.fw-brand__mark img').evaluate((el) => {
    const cs = getComputedStyle(el); return [cs.backgroundColor, cs.paddingLeft, cs.borderLeftWidth, cs.boxShadow];
  })).toEqual(['rgba(0, 0, 0, 0)', '0px', '0px', 'none']);
  // The tool loads in the background once the start page shows: switching pages is instant.
  await expect(page.locator('iframe.fw-enterprise__frame[data-page="tool"]')).toHaveClass(/is-ready/);
  await expect.poll(() => bars(home)).toEqual({ bar: rgb('#8b1e2d'), barText: rgb('#adb9c9'), rail: null, railIcon: null });
  expect(await contrastOn(home, '.fw-brand', '.fw-appbar')).toBeGreaterThanOrEqual(4.5);
  // "Two bars": title bar primary (white text), side bar secondary (checked on the tool below).
  await dlg.getByRole('radio', { name: 'Two bars' }).click();
  await expect(dlg.locator('[data-where="secondary"]')).toHaveText('side bar');
  await expect.poll(() => bars(home)).toEqual({ bar: rgb('#8b1e2d'), barText: rgb('#ffffff'), rail: null, railIcon: null });
  await expect(home.locator('.fw-brand__mark img')).toHaveAttribute('src', /^data:image\/svg\+xml/);
  expect(await contrastOn(home, '.fw-brand', '.fw-appbar')).toBeGreaterThanOrEqual(4.5);
  expect(await home.evaluate(() => document.title)).toContain('Acme Red');
  await expect(home.locator('.fw-home')).toBeVisible();
  await expect(home.locator('#fw-enterprise')).toHaveCount(0);

  // Typing again updates the same frame in place (no reload).
  const marker = await home.evaluate(() => { (window as unknown as { __kept: number }).__kept = 1; return 1; });
  await dlg.getByLabel('Company name').fill('Acme Blue');
  await dlg.locator('#fw-ent-primary').fill('#1d4ed8');
  await expect(home.locator('.fw-brand__word')).toHaveText('Acme Blue');
  await expect.poll(() => bg(home, '.fw-appbar')).toBe(rgb('#1d4ed8'));
  expect(await home.evaluate(() => (window as unknown as { __kept?: number }).__kept)).toBe(marker);

  // A tool: title bar and side bar in the company's colours, the tool itself without them.
  await dlg.getByRole('radio', { name: 'A tool' }).click();
  const tool = await previewFrame(page, 'tool', 'Acme Blue');
  await expect.poll(() => bars(tool)).toEqual({ bar: rgb('#1d4ed8'), barText: rgb('#ffffff'), rail: rgb('#4b5563'), railIcon: rgb('#cdcfd3') });
  expect(await contrastOn(tool, '.fw-rail__item:not(.is-active)', '.fw-rail')).toBeGreaterThanOrEqual(4.5);
  await dlg.getByRole('radio', { name: 'Fill + text' }).click();
  await expect.poll(() => bars(tool), 'fill + text: both bars blue, the grey lightened as text')
    .toEqual({ bar: rgb('#1d4ed8'), barText: rgb('#cad6e6'), rail: rgb('#1d4ed8'), railIcon: rgb('#cad6e6') });
  expect(await contrastOn(tool, '.fw-rail__item:not(.is-active)', '.fw-rail')).toBeGreaterThanOrEqual(4.5);
  const toolColours = await tool.evaluate(() => [...document.querySelectorAll('main *')].flatMap((el) => {
    const cs = getComputedStyle(el); return [cs.backgroundColor, cs.color, cs.borderTopColor];
  }));
  expect(toolColours.length).toBeGreaterThan(20);
  expect(toolColours).not.toContain(rgb('#1d4ed8'));
  expect(await tool.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent-fill').trim())).not.toBe('#1d4ed8');

  // Dark: only the preview switches.
  await dlg.getByRole('radio', { name: 'Dark' }).click();
  await expect(tool.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect.poll(() => bg(tool, '.fw-appbar'), 'the title bar keeps the brand colour in dark mode').toBe(rgb('#1d4ed8'));

  // The real page never changed, and nothing of the preview stays behind.
  expect(await realPage(page)).toEqual(before);
  await dlg.locator('.fw-dialog__foot').getByRole('button', { name: 'Close' }).click();
  await expect(dlg).toBeHidden();
  expect(await realPage(page)).toEqual(before);
  expect(await page.evaluate(() => localStorage.getItem('oo-theme'))).toBe('light');
  expect(await page.evaluate(() => localStorage.getItem('fw:recent') || '')).not.toContain('text-tools');
  await page.goto('/tools/text-tools');
  await expect(page.locator('.fw-brand__word')).toHaveText('Fernwork');
  expect(await cssVar(page, '--brand-fill')).toBe('#3f3f46');
  await expect(page.locator('html')).not.toHaveAttribute('data-tenant');
});

test('the preview frame takes its design only from the dialog', async ({ page }) => {
  await quietStart(page);
  await page.goto('/');
  await fillDesign(page, { name: 'Acme Red', primary: '#8b1e2d', secondary: '#4b5563' });
  const home = await previewFrame(page, 'home', 'Acme Red');
  // A message from anyone but the dialog (here: the frame itself) is ignored.
  await home.evaluate(() => window.postMessage({ type: 'fw-preview', seq: 99, theme: { name: 'Evil Inc', primary: '#00ff00' } }, '*'));
  await page.waitForTimeout(300);
  await expect(home.locator('.fw-brand__word')).toHaveText('Acme Red');
  // The same page opened directly with ?fw-preview is the normal site (no parent to theme it).
  await page.goto('/?fw-preview=dark');
  await expect(page.locator('.fw-brand__word')).toHaveText('Fernwork');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('colours from the logo: suggestions, automatic pair, pipette', async ({ page }) => {
  await quietStart(page);
  await page.goto('/');
  const dlg = await openDialog(page);
  await dlg.getByLabel('Company name').fill('Blue Yellow');
  await dlg.locator('input[type=file]').setInputFiles(BLUE_YELLOW);
  const chips = dlg.locator('[data-chips="primary"] [data-hex]');
  await expect(chips.first()).toBeVisible();
  const hexes = await chips.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.hex));
  // Blue and yellow are found; the white background is never a suggestion.
  expect(hexes).toContain('#1d4ed8');
  expect(hexes).toContain('#facc15');
  expect(hexes.some((h) => /^#f[a-f]f[a-f]f[a-f]$/.test(h!))).toBe(false);
  expect(hexes.length).toBeLessThanOrEqual(6);
  // Untouched colours follow the logo: the bigger coloured area is the primary.
  await expect(dlg.locator('#fw-ent-primary')).toHaveValue('#1d4ed8');
  await expect(dlg.locator('#fw-ent-secondary')).toHaveValue('#facc15');
  const home = await previewFrame(page, 'home', 'Blue Yellow');
  await expect.poll(() => bg(home, '.fw-appbar')).toBe(rgb('#1d4ed8'));

  // A chip sets a field; from then on a new logo leaves the colours alone.
  await dlg.locator('[data-chips="secondary"] [data-hex="#1d4ed8"]').click();
  await expect(dlg.locator('#fw-ent-secondary')).toHaveValue('#1d4ed8');
  await dlg.locator('input[type=file]').setInputFiles(LOGO);
  await expect(dlg.locator('[data-chips="primary"] [data-hex="#8b1e2d"]')).toBeVisible();
  await expect(dlg.locator('#fw-ent-primary')).toHaveValue('#1d4ed8');

  // Pipette: the enlarged logo, a click on its red square takes that pixel.
  await dlg.getByRole('button', { name: 'Secondary colour: pick from the logo' }).click();
  const canvas = dlg.locator('[data-picker-canvas]');
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: box.width * 0.2, y: box.height * 0.3 } });
  await expect(dlg.locator('#fw-ent-secondary')).toHaveValue('#8b1e2d');
  await expect(dlg.locator('[data-picker]')).toBeHidden();

  // A PNG with transparent parts: colours of its opaque pixels only.
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 120; c.height = 60;
    const x = c.getContext('2d')!;
    x.fillStyle = '#c8102e'; x.fillRect(0, 0, 70, 60);
    x.fillStyle = '#333333'; x.fillRect(80, 10, 30, 40);
    return c.toDataURL('image/png').split(',')[1];
  });
  await dlg.getByRole('button', { name: 'Reset' }).click();
  await dlg.locator('input[type=file]').setInputFiles({ name: 'mark.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await expect(dlg.locator('#fw-ent-primary')).toHaveValue('#c8102e');
  await expect(dlg.locator('#fw-ent-secondary')).toHaveValue('#333333');
  expect(await dlg.locator('[data-chips="primary"] [data-hex]').count()).toBe(2);
});

test('Download preview saves a PNG of what the preview shows', async ({ page }, testInfo) => {
  await quietStart(page);
  await page.goto('/');
  const dlg = await fillDesign(page, { name: 'Acme Red', primary: '#8b1e2d', secondary: '#4b5563' });
  await dlg.locator('input[type=file]').setInputFiles(LOGO);
  await previewFrame(page, 'home', 'Acme Red');
  // The picture follows the preview (here a tool, with its side bar), for both ways of applying the colours.
  await dlg.getByRole('radio', { name: 'A tool' }).click();
  const tool = await previewFrame(page, 'tool', 'Acme Red');
  for (const [scheme, rail] of [['Fill + text', [0x8b, 0x1e, 0x2d]], ['Two bars', [0x4b, 0x55, 0x63]]] as const) {
    await dlg.getByRole('radio', { name: scheme }).click();
    await expect.poll(() => bg(tool, '.fw-rail')).toBe(rgb(`#${rail.map((v) => v.toString(16).padStart(2, '0')).join('')}`));
    const [download] = await Promise.all([page.waitForEvent('download'), dlg.getByRole('button', { name: 'Download preview' }).click()]);
    expect(download.suggestedFilename()).toBe('acme-red-preview-tool-light.png');
    const file = testInfo.outputPath(`preview-${scheme.replace(/\W+/g, '-')}.png`);
    await download.saveAs(file);
    if (process.env.FW_SHOTS_DIR) await download.saveAs(`${process.env.FW_SHOTS_DIR}/download-${scheme.replace(/\W+/g, '-')}.png`);
    const bytes = readFileSync(file);
    expect(bytes.subarray(1, 4).toString()).toBe('PNG');
    expect(bytes.readUInt32BE(16), 'width (2×)').toBe(2200);
    expect(bytes.readUInt32BE(20), 'height (2×)').toBe(1440);
    const probe = await pngProbe(page, bytes);
    expect(probe.bar, `${scheme}: title bar`).toEqual([0x8b, 0x1e, 0x2d]);
    expect(probe.rail, `${scheme}: side bar`).toEqual(rail);
    expect(probe.colours, 'text and controls drawn, not an empty page').toBeGreaterThan(8);
  }
  // The theme as tenants/<slug>.json (docs/enterprise/SETUP.md), with the scheme and the logo's file name.
  const [json] = await Promise.all([page.waitForEvent('download'), dlg.getByRole('button', { name: 'Download theme' }).click()]);
  expect(json.suggestedFilename()).toBe('acme-red.json');
  const jsonFile = testInfo.outputPath('acme-red.json');
  await json.saveAs(jsonFile);
  expect(JSON.parse(readFileSync(jsonFile, 'utf8'))).toEqual({ name: 'Acme Red', logo: 'acme-red.svg', primary: '#8b1e2d', secondary: '#4b5563', scheme: 'two-bars' });
});

/** Colours at the title bar and the side bar of a downloaded preview PNG, and how many colours its page area has. */
async function pngProbe(page: Page, bytes: Buffer) {
  return page.evaluate(async (b64) => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const x = c.getContext('2d')!; x.drawImage(img, 0, 0);
    const at = (px: number, py: number) => [...x.getImageData(px, py, 1, 1).data.slice(0, 3)];
    const page = x.getImageData(300, 300, 1600, 900).data; const seen = new Set<number>();
    for (let i = 0; i < page.length; i += 4 * 97) seen.add((page[i] << 16) | (page[i + 1] << 8) | page[i + 2]);
    return { bar: at(1800, 30), rail: at(8, 600), colours: seen.size };
  }, bytes.toString('base64'));
}

test('a light yellow and white design gets notes, and the bars stay readable in both schemes', async ({ page }) => {
  await quietStart(page);
  await page.goto('/');
  const dlg = await fillDesign(page, { name: 'Sunny', primary: '#fde047', secondary: '#ffffff' });
  // Fill + text: white text on yellow cannot be read; it becomes a grey of the same (no) hue.
  await expect(await notes(dlg)).toContainText('Text and icons on the bars use #636363 instead of #ffffff');
  const home = await previewFrame(page, 'home', 'Sunny');
  await expect.poll(() => bars(home)).toEqual({ bar: rgb('#fde047'), barText: rgb('#636363'), rail: null, railIcon: null });
  expect(await contrastOn(home, '.fw-brand', '.fw-appbar')).toBeGreaterThanOrEqual(4.5);
  await dlg.getByRole('radio', { name: 'A tool' }).click();
  const tool = await previewFrame(page, 'tool', 'Sunny');
  await expect.poll(() => bars(tool)).toEqual({ bar: rgb('#fde047'), barText: rgb('#636363'), rail: rgb('#fde047'), railIcon: rgb('#636363') });
  await dlg.getByRole('radio', { name: 'Two bars' }).click();
  await expect(await notes(dlg)).toContainText('dark mode');
  await expect.poll(() => bg(tool, '.fw-rail')).toBe(rgb('#ffffff'));
  expect(await contrastOn(tool, '.fw-brand', '.fw-appbar')).toBeGreaterThanOrEqual(4.5);
  expect(await contrastOn(tool, '.fw-rail__item:not(.is-active)', '.fw-rail')).toBeGreaterThanOrEqual(4.5);
  await dlg.getByRole('radio', { name: 'Dark' }).click();
  await expect(tool.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect.poll(() => bg(tool, '.fw-rail'), 'white side bar becomes the dark surface').toBe(rgb('#18181b'));
  // The rail icons ease their colour (components.css transition): wait for the settled colour, not the first frame.
  await expect.poll(() => contrastOn(tool, '.fw-rail__item:not(.is-active)', '.fw-rail')).toBeGreaterThanOrEqual(4.5);
});

test('"Request" writes the email, and the offer page shows the design', async ({ page }) => {
  await quietStart(page);
  await page.goto('/');
  const dlg = await fillDesign(page, { name: 'Acme Red', primary: '#8b1e2d', secondary: '#4b5563' });
  // "Request Fernwork for Enterprise" opens the email app with the request (Rückmeldung 2026-11-14); the page stays.
  await dlg.getByRole('button', { name: 'Request Fernwork for Enterprise' }).click();
  // Both buttons build the email with requestMail() (enterprise.js); its text is checked on the offer page below.
  await expect(page.locator('.fw-toast')).toContainText('info@fernwork.net');
  await expect(page).toHaveURL(/\/$/);
  await expect(dlg).toBeVisible();
  // The lede links the offer page, which shows the design as form data.
  await dlg.getByRole('link', { name: 'What Fernwork for Enterprise includes' }).click();
  await expect(page).toHaveURL(/\/enterprise$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Fernwork for Enterprise');
  await expect(page.locator('#ent-slug')).toHaveText('acme-red');
  await expect(page.locator('#ent-name')).toHaveText('Acme Red');
  // Fill + text (the default): both bars in the primary colour, the secondary as text.
  expect(await bg(page, '#ent-bar')).toBe(rgb('#8b1e2d'));
  expect(await bg(page, '#ent-rail')).toBe(rgb('#8b1e2d'));
  expect(await fg(page, '#ent-bar')).toBe(rgb('#adb9c9'));
  // Form data only: the page itself is Fernwork's.
  await expect(page.locator('html')).not.toHaveAttribute('data-tenant');
  await expect(page.locator('.fw-brand__word')).toHaveText('Fernwork');
  expect(await textOnFill(page, '#ent-mail')).toBeGreaterThanOrEqual(4.5);
  await expect(page.locator('#ent-mail svg')).toHaveCount(1);
  const href = (await page.locator('#ent-mail').getAttribute('href'))!;
  // The address comes from the code: the imprint is not on the Oracle machine (its export leaves legal/ and de/ out).
  // legal-pages.spec.ts holds this address and the imprint equal where the pages are.
  const address = await page.evaluate(async () => (await import('/assets/kit/enterprise.js' as string)).CONTACT);
  expect(address).toMatch(/^[^@\s]+@[^@\s]+$/);
  expect(href.startsWith(`mailto:${address}?`)).toBe(true);
  const body = decodeURIComponent(href);
  expect(body).toContain('subject=Fernwork for Enterprise – Acme Red');
  expect(body).toContain('Primary colour: #8b1e2d');
  expect(body).toContain('Subdomain: acme-red.fernwork.net');
  expect(body).toContain('Colours applied as: fill + text');
  expect(await page.locator('main').innerText()).not.toMatch(/€|\$\d|price/i);
  // "Preview your design" opens the dialog with the same values.
  await page.locator('#ent-edit').click();
  await expect(page.getByRole('dialog', { name: 'For enterprise' }).getByLabel('Company name')).toHaveValue('Acme Red');
});

async function textOnFill(page: Page, sel: string) {
  return page.locator(sel).evaluate((el) => {
    const rgbOf = (c: string) => (c.match(/[\d.]+/g) || []).slice(0, 3).map(Number).map((v) => v / 255);
    const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const lum = (c: string) => { const [r, g, b] = rgbOf(c).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const cs = getComputedStyle(el); const a = lum(cs.color); const b = lum(cs.backgroundColor);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
}

const { defaultBrowserType: _, ...pixel } = devices['Pixel 7'];
test.describe('phone', () => {
  test.use({ ...pixel, viewport: { width: 390, height: 844 } });
  test('"For enterprise" sits in the ⋯ menu; the preview comes below the fields', async ({ page }) => {
    await quietStart(page);
    await page.goto('/');
    await expect(page.locator('#fw-enterprise')).toBeHidden();
    await page.locator('#fw-more').click();
    await page.getByRole('menuitem', { name: 'For enterprise' }).click();
    const dlg = page.getByRole('dialog', { name: 'For enterprise' });
    await expect(dlg).toBeVisible();
    await dlg.getByLabel('Company name').fill('Acme Red');
    await previewFrame(page, 'home', 'Acme Red');
    const field = (await dlg.locator('#fw-ent-secondary').boundingBox())!;
    const stage = (await dlg.locator('[data-stage]').boundingBox())!;
    expect(stage.y).toBeGreaterThan(field.y);
    expect(stage.width).toBeGreaterThan(300);
    expect(stage.x + stage.width).toBeLessThanOrEqual(390);
  });
});
