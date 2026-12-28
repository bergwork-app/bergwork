import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { REPO_ROOT, resetAppState } from './util';

// Conversion-pair landing pages (tools/<slug>.html) on the real unit-converter engine.

const SLUGS = [
  'cm-to-inches', 'inches-to-cm', 'feet-to-meters', 'meters-to-feet', 'km-to-miles', 'miles-to-km',
  'sqft-to-sqm', 'sqm-to-sqft', 'ml-to-oz', 'oz-to-ml', 'liters-to-gallons', 'gallons-to-liters',
  'lbs-to-kg', 'kg-to-lbs', 'oz-to-grams', 'grams-to-oz', 'c-to-f', 'f-to-c', 'mph-to-kmh', 'kmh-to-mph',
  'mb-to-gb', 'gb-to-mb', 'l100km-to-mpg', 'mpg-to-l100km',
];

test.describe('Unit conversion-pair pages', () => {
  test('lbs to kg is focused on its pair with an answer, formula, common values and related pairs', async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/lbs-to-kg');
    await expect(page.locator('h1')).toHaveText('lbs to kg');
    await expect(page).toHaveTitle(/^lbs to kg — Pounds to kilograms converter \| Fernwork$/);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://fernwork.net/tools/lbs-to-kg');
    await expect(page.locator('#from-unit-weight')).toHaveValue('lb');
    await expect(page.locator('#to-unit-weight')).toHaveValue('kg');
    await expect(page.locator('#from-value-weight')).toHaveValue('1');
    await expect(page.locator('#to-value-weight')).toHaveValue('0.45359237');
    await expect(page.locator('#from-value-weight')).toHaveAccessibleName('Pounds');
    await expect(page.locator('#to-value-weight')).toHaveAccessibleName('Kilograms');
    await expect(page.locator('#conversion-formula-weight')).toHaveText('kg = lb × 0.45359237');
    // Nothing else in the way: no free-text field, unit search or full reference table on a pair page.
    await expect(page.locator('#unit-query-weight')).toHaveCount(0);
    await expect(page.locator('#from-unit-search-weight')).toHaveCount(0);
    await expect(page.locator('#ref-tbody-weight')).toHaveCount(0);

    await page.locator('#from-value-weight').fill('150');
    await expect(page.locator('#to-value-weight')).toHaveValue('68.0388555');
    await expect(page).toHaveURL(/\/tools\/lbs-to-kg\?v=150$/);
    await expect(page.locator('[data-pair-value="150"]')).toHaveClass(/is-current/);

    await page.getByRole('button', { name: 'Use 10 lb' }).click();
    await expect(page.locator('#from-value-weight')).toHaveValue('10');
    await expect(page.locator('#to-value-weight')).toHaveValue('4.5359237');
    await expect(page.locator('[data-pair-value="10"]')).toHaveClass(/is-current/);

    const related = page.locator('.uc-pair__related');
    await expect(related.getByRole('link', { name: 'kg to lbs' })).toHaveAttribute('href', './kg-to-lbs');
    await expect(related.getByRole('link', { name: /All weight units/ })).toHaveAttribute('href', './unit-converter#weight');
    await expect(page.locator('.uc-pair__faq h3').first()).toHaveText('How do I convert pounds to kilograms?');
    // The rail marks Units › Weight.
    await expect(page.locator('.fw-rail__item[data-cat="units"]')).toHaveAttribute('aria-current', 'true');
  });

  test('a share link with a value opens the pair with that value', async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/c-to-f?v=37');
    await expect(page.locator('#from-value-temperature')).toHaveValue('37');
    await expect(page.locator('#to-value-temperature')).toHaveValue('98.6');
    await expect(page.locator('#conversion-formula-temperature')).toHaveText('°F = °C × 9/5 + 32');
  });

  test('swap opens the reverse pair page and keeps the quantity', async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/lbs-to-kg?v=150');
    await expect(page.locator('#to-value-weight')).toHaveValue('68.0388555');
    await page.locator('#swap-btn-weight').click();
    await expect(page).toHaveURL(/\/tools\/kg-to-lbs\?v=68\.0388555$/);
    await expect(page.locator('h1')).toHaveText('kg to lbs');
    await expect(page.locator('#from-value-weight')).toHaveValue('68.0388555');
    await expect(page.locator('#to-value-weight')).toHaveValue('150');
    await page.goBack();
    await expect(page.locator('h1')).toHaveText('lbs to kg');
  });

  test('another unit leads to that pair page, or to the category hub when there is none', async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/lbs-to-kg?v=2');
    await page.locator('#to-unit-weight').selectOption('g');
    await expect(page).toHaveURL(/\/tools\/unit-converter\?from=lb&to=g&v=2#weight$/);
    await expect(page.locator('#from-unit-weight')).toHaveValue('lb');
    await expect(page.locator('#to-unit-weight')).toHaveValue('g');
    await expect(page.locator('#to-value-weight')).toHaveValue('907.18474');

    await page.goto('/tools/kg-to-lbs?v=1');
    await page.locator('#to-unit-weight').selectOption('oz');
    await expect(page).toHaveURL(/\/tools\/unit-converter\?from=kg&to=oz&v=1#weight$/);
    await page.goto('/tools/grams-to-oz?v=1000');
    await page.locator('#from-unit-weight').selectOption('kg');
    // 1000 g = 1 kg: the quantity survives the unit change and kg → oz has no page of its own.
    await expect(page).toHaveURL(/from=kg&to=oz&v=1#weight$/);
  });

  test('pair pages leave the category hub state alone', async ({ page }) => {
    await page.goto('/tools/unit-converter#weight');
    await page.evaluate(() => { localStorage.clear(); localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
    await page.goto('/tools/unit-converter#weight');
    await page.locator('#from-unit-weight').selectOption('g');
    await page.locator('#to-unit-weight').selectOption('oz');
    await page.locator('#from-value-weight').fill('250');
    await page.goto('/tools/lbs-to-kg');
    await page.locator('#from-value-weight').fill('7');
    await expect(page.locator('#to-value-weight')).toHaveValue('3.17514659');
    await page.goto('/tools/unit-converter#weight');
    await expect(page.locator('#from-unit-weight')).toHaveValue('g');
    await expect(page.locator('#to-unit-weight')).toHaveValue('oz');
    await expect(page.locator('#from-value-weight')).toHaveValue('250');
  });

  test('category hubs link their popular pairs', async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/unit-converter#weight');
    const popular = page.locator('#tab-weight .uc-popular');
    await expect(popular.getByRole('link', { name: 'lbs to kg', exact: true })).toHaveAttribute('href', './lbs-to-kg');
    await popular.getByRole('link', { name: 'lbs to kg', exact: true }).click();
    await expect(page).toHaveURL(/\/tools\/lbs-to-kg$/);
    await expect(page.locator('#to-value-weight')).toHaveValue('0.45359237');
  });

  test('every pair page is static, canonical, in the sitemap and in tool search', async ({ page }) => {
    const sitemap = readFileSync(resolve(REPO_ROOT, 'sitemap.xml'), 'utf8');
    for (const slug of SLUGS) {
      const html = readFileSync(resolve(REPO_ROOT, 'tools', `${slug}.html`), 'utf8');
      expect(html, slug).toContain(`<link rel="canonical" href="https://fernwork.net/tools/${slug}">`);
      expect(html, slug).toMatch(/<h1>[^<]+<\/h1>/);
      expect(html, slug).toContain('<meta name="description" content="');
      expect((html.match(/data-pair-value=/g) || []).length, slug).toBe(10);
      expect(html, slug).toContain('class="uc-pair__faq"');
      expect(sitemap, slug).toContain(`<loc>https://fernwork.net/tools/${slug}</loc>`);
    }
    await page.goto('/tools/unit-converter#weight');
    const hits = await page.evaluate(async () => {
      const shellUrl = '/assets/kit/shell.js';
      const shell = await import(shellUrl);
      return shell.search('lbs to kg').map((hit: any) => hit.item?.id);
    });
    expect(hits[0]).toBe('lbs-to-kg');
  });

  test('fits a phone screen with touch-sized controls', async ({ page }) => {
    await resetAppState(page);
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto('/tools/cm-to-inches?v=180');
    await expect(page.locator('#to-value-length')).toHaveValue('70.86614173');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    const swap = await page.locator('#swap-btn-length').boundingBox();
    expect(swap?.width).toBeGreaterThanOrEqual(44);
    const copy = await page.locator('#copy-result-length').boundingBox();
    expect(copy?.height).toBeGreaterThanOrEqual(44);
  });

  test.describe('with a German browser locale', () => {
    test.use({ locale: 'de-DE' });
    test('still shows decimal points', async ({ page }) => {
      await resetAppState(page);
      await page.goto('/tools/km-to-miles?v=21.0975');
      await expect(page.locator('#to-value-length')).toHaveValue('13.10937873');
      await expect(page.locator('[data-pair-value="21.0975"] td').nth(1)).toHaveText('13.1094');
    });
  });
});

test.describe('Unit converter hub details', () => {
  test('Saved & recent toggles from its button and closes on Escape or an outside click (G4)', async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/unit-converter#length');
    const summary = page.locator('#tab-length .unit-saved-menu summary');
    const panel = page.locator('#tab-length .unit-saved-content');
    await expect(summary).toHaveAttribute('aria-expanded', 'false');
    await summary.click();
    await expect(panel).toBeVisible();
    await expect(summary).toHaveAttribute('aria-expanded', 'true');
    await summary.click();
    await expect(panel).toBeHidden();
    await expect(summary).toHaveAttribute('aria-expanded', 'false');

    await summary.click();
    await expect(panel).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(summary).toBeFocused();

    await summary.click();
    await expect(panel).toBeVisible();
    await page.locator('#tab-length .uc-formula').click();
    await expect(panel).toBeHidden();
    await expect(summary).toHaveAttribute('aria-expanded', 'false');
  });

  test('a share link to a composite unit starts from its example instead of an error', async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/unit-converter?from=dms&to=deg&v=1#angle');
    await expect(page.locator('#from-unit-angle')).toHaveValue('dms');
    await expect(page.locator('#converter-status-angle')).toHaveText('');
    await expect(page.locator('#to-value-angle')).not.toHaveValue('');
    await expect(page.locator('.converter-composite[data-side="from"] [data-part="deg"]')).not.toHaveValue('');
  });

  test('reference copy buttons are labelled buttons', async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/unit-converter#length');
    const copy = page.locator('#ref-tbody-length .copy-result').first();
    await expect(copy).toHaveAttribute('type', 'button');
    await expect(copy).toHaveAccessibleName(/^Copy .+ mm$/);
  });
});

test.describe('Units review fixes', () => {
  test.describe('on a touch phone', () => {
    test.use({ viewport: { width: 320, height: 844 }, hasTouch: true, isMobile: true });
    test('Copy result is a 44 × 44 px target on hubs and pair pages', async ({ page }) => {
      await resetAppState(page);
      for (const [url, id] of [['/tools/unit-converter#weight', '#copy-result-weight'], ['/tools/lbs-to-kg', '#copy-result-weight']]) {
        await page.goto(url);
        const box = await page.locator(id).boundingBox();
        expect(box?.width, url).toBeGreaterThanOrEqual(44);
        expect(box?.height, url).toBeGreaterThanOrEqual(44);
      }
    });

    test('default results are fully readable at 320 px', async ({ page }) => {
      await resetAppState(page);
      for (const [url, id] of [
        ['/tools/ml-to-oz', '#to-value-volume'], ['/tools/l100km-to-mpg', '#to-value-fuel'],
        ['/tools/lbs-to-kg', '#to-value-weight'], ['/tools/unit-converter#weight', '#to-value-weight'],
      ]) {
        await page.goto(url);
        const field = page.locator(id);
        await expect(field).not.toHaveValue('');
        const fits = await field.evaluate((input: HTMLInputElement) => input.scrollWidth <= input.clientWidth + 1);
        expect(fits, `${url} ${await field.inputValue()}`).toBe(true);
      }
    });
  });

  test('picking a saved pair returns the focus to Saved & recent (G4)', async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/unit-converter#weight');
    await page.locator('#from-unit-weight').selectOption('g');
    await page.locator('#to-unit-weight').selectOption('oz');
    await page.locator('#favorite-pair-weight').click();
    await page.locator('#from-unit-weight').selectOption('kg');
    await page.locator('#to-unit-weight').selectOption('lb');
    const summary = page.locator('#tab-weight .unit-saved-menu summary');
    await summary.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#tab-weight .unit-saved-content')).toBeVisible();
    const favorite = page.locator('#unit-favorites-weight button').first();
    await favorite.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#from-unit-weight')).toHaveValue('g');
    await expect(page.locator('#to-unit-weight')).toHaveValue('oz');
    await expect(page.locator('#tab-weight .unit-saved-content')).toBeHidden();
    await expect(summary).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#tab-weight .unit-saved-content')).toBeVisible();
  });
});
