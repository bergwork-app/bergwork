import { devices, expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { FIXTURES } from './util';

// Phones: the storage notice never covers a tool's bottom bar until it is dismissed (it rises above fixed or
// in-layout bars, but stays at the bottom over ordinary scrolling content), and Viewers/Canvas give their title row
// to the work area because the app bar and frame bar already name the tool and the file.

test.use({ ...devices['Pixel 7'] });

const box = async (locator: import('@playwright/test').Locator) => (await locator.boundingBox())!;

test('the storage notice rises above a viewer bottom bar', async ({ page }) => {
  await page.goto('/tools/viewers#dxf');
  await page.locator('input[type=file][accept*="dxf"]').first().setInputFiles(resolve(FIXTURES, 'geo', 'plan.dxf'));
  const layers = page.getByRole('button', { name: /^Layers/ }).first();
  await expect(layers).toBeVisible();
  const notice = page.locator('#oo-consent-notice');
  await expect(notice).toBeVisible();
  await expect.poll(async () => (await box(notice)).y + (await box(notice)).height <= (await box(layers)).y).toBe(true);
  await expect(notice).toContainText('Preferences stay in this browser.');
});

test('over scrolling content the storage notice stays at the bottom', async ({ page }) => {
  await page.goto('/');
  const notice = page.locator('#oo-consent-notice');
  await expect(notice).toBeVisible();
  await page.waitForTimeout(600);
  const { y, height } = await box(notice);
  const viewport = page.viewportSize()!;
  expect(viewport.height - (y + height)).toBeLessThan(24);
});

test('viewers and canvas keep their title for screen readers but not on screen', async ({ page }) => {
  for (const route of ['/tools/viewers#markdown', '/tools/canvas#draw']) {
    await page.goto(route);
    const title = page.locator('.fw-page-header__top:has(#fw-page-title)');
    await expect(title).toHaveCount(1);
    await expect.poll(async () => (await title.boundingBox())?.height ?? 0).toBeLessThanOrEqual(1);
  }
});
