import { test, expect, type Page, type Locator } from '@playwright/test';

// Kit icon tiles (All-tools sheet and popover, ⌘K results, Recent, home map) centre their glyph. The mobile
// switcher sheet used to push every category glyph 5 px right and rotated the current category's glyph by 90°
// (a chevron rule matched the glyph too).

async function open(page: Page, url: string) {
  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await page.goto(url);
  await expect(page.locator('header.fw-appbar')).toBeVisible();
}

async function expectCentred(tiles: Locator, min: number) {
  const offsets = await tiles.evaluateAll((els) => els.map((tile) => {
    const svg = tile.querySelector('svg');
    if (!svg) return { dx: 99, dy: 99, rotated: true };
    const t = tile.getBoundingClientRect(), s = svg.getBoundingClientRect();
    return {
      dx: Math.abs(s.left + s.width / 2 - (t.left + t.width / 2)),
      dy: Math.abs(s.top + s.height / 2 - (t.top + t.height / 2)),
      rotated: getComputedStyle(svg).transform !== 'none',
    };
  }));
  expect(offsets.length).toBeGreaterThanOrEqual(min);
  for (const o of offsets) {
    expect(o.dx).toBeLessThanOrEqual(0.5);
    expect(o.dy).toBeLessThanOrEqual(0.5);
    expect(o.rotated).toBe(false);
  }
}

test.describe('Icon tiles (touch)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('All-tools sheet: category glyphs are centred, only the chevron of the open category turns', async ({ page }) => {
    await open(page, '/tools/converters#image');
    await page.locator('#fw-switcher').tap();
    const sheet = page.getByRole('dialog', { name: 'All tools' });
    await expect(sheet).toBeVisible();
    await expectCentred(sheet.locator('.fw-tslist__cat .fw-catalog__icon'), 10);
    const convert = sheet.getByRole('button', { name: 'Convert', exact: true });
    await expect(convert).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(() => convert.locator('.fw-tslist__chev').evaluate((el) => getComputedStyle(el).transform)).not.toBe('none');
  });

  test('All-tools sheet: search, group labels, Recent chips and category tiles share one left edge', async ({ page }) => {
    await open(page, '/tools/converters#image');
    await page.locator('#fw-switcher').tap();
    const sheet = page.getByRole('dialog', { name: 'All tools' });
    await expect(sheet).toBeVisible();
    const lefts = await sheet.evaluate((d) => [
      d.querySelector('.fw-switcher-sheet__search'),
      ...d.querySelectorAll('.fw-tslist__group'),
      d.querySelector('.fw-recent-chips .fw-chip'),
      ...d.querySelectorAll('.fw-tslist__cat .fw-catalog__icon'),
    ].filter(Boolean).map((el) => Math.round((el as Element).getBoundingClientRect().left)));
    expect(lefts.length).toBeGreaterThan(10);
    expect(new Set(lefts).size, lefts.join(',')).toBe(1);
  });

  test('command bar and home map tiles are centred on a phone', async ({ page }) => {
    await open(page, '/');
    await expectCentred(page.locator('#tool-map .fw-catalog__icon'), 10);
    await page.locator('#fw-search-mobile').tap();
    await expectCentred(page.getByRole('dialog', { name: 'Search tools' }).locator('.fw-cmd__icon'), 4);
  });
});

test('desktop switcher popover, ⌘K and Recent tiles are centred', async ({ page }) => {
  await open(page, '/tools/text-tools#json');
  await page.locator('#fw-switcher').click();
  await expectCentred(page.locator('.fw-popover.fw-switcher .fw-catalog__icon'), 10);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+k');
  await expectCentred(page.getByRole('dialog', { name: 'Search tools' }).locator('.fw-cmd__icon'), 4);
  await page.keyboard.press('Escape');
  await page.locator('#fw-recent').click();
  await expectCentred(page.locator('.fw-popover[aria-label="Recent"] .fw-recent__icon'), 1);
});
