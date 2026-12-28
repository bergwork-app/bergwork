import { test, expect } from '@playwright/test';

// Search rows name the category (and the sub-tool when it adds something) without repeating the row's own name:
// no "PDF Tools · PDF Tools" or "JSON Formatter — Text · JSON Formatter".

test('command bar result meta never repeats a part or the tool name', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await page.goto('/tools/crypto#hash');
  await page.keyboard.press('Control+k');
  const bar = page.getByRole('dialog', { name: 'Search tools' });
  await expect(bar).toBeVisible();
  for (const q of ['pdf', 'json', 'qr', 'kg', 'heic']) {
    await bar.locator('input').fill(q);
    const rows = await bar.locator('.fw-cmd__item').evaluateAll((items) => items.map((it) => ({
      name: it.querySelector('.fw-cmd__name')?.textContent?.trim() || '',
      meta: it.querySelector('.fw-cmd__meta')?.textContent?.trim() || '',
    })));
    expect(rows.length).toBeGreaterThan(0);
    for (const { name, meta } of rows) {
      const parts = meta ? meta.split(' · ') : [];
      expect(new Set(parts).size, `${name}: ${meta}`).toBe(parts.length);
      expect(parts, `${name}: ${meta}`).not.toContain(name);
    }
  }
  await bar.locator('input').fill('merge pdf');
  await expect(bar.locator('.fw-cmd__item').first().locator('.fw-cmd__meta')).toHaveText('PDF Tools');
  await bar.locator('input').fill('kg to lbs');
  await expect(bar.locator('.fw-cmd__item').first().locator('.fw-cmd__meta')).toHaveText('Units · Weight');
});

test('a narrow result list shortens the category, never the tool name first', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await page.setViewportSize({ width: 412, height: 839 });
  await page.goto('/404.html');
  const search = page.locator('main input').first();
  await search.fill('json');
  const row = page.locator('.fw-cmd__item', { hasText: 'JSON to CSV' }).first();
  await expect(row).toBeVisible();
  const name = row.locator('.fw-cmd__name');
  // Not truncated: its full text fits.
  expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});
