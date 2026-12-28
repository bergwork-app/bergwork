import { expect, test } from '@playwright/test';
import { importThroughMenu, manifest, mountForTest } from './helpers';
import { rampPng } from './qa-helpers';

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

test('Merge of a 16-bit layer says once, and only for a moment, that the result has 8 bits', async ({ page }) => {
  await mountForTest(page);
  await page.getByTestId('widthInput').fill('256');
  await page.getByTestId('heightInput').fill('64');
  await page.getByTestId('createCanvas').click();
  for (const name of ['one.png', 'two.png']) await importThroughMenu(page, [{ name, mimeType: 'image/png', buffer: rampPng(16, 256, 64) }]);
  await expect.poll(async () => (await manifest(page)).layers.length).toBe(3);
  const notice = page.getByTestId('eight-bit-notice');
  await expect(notice).toHaveCount(0);
  await page.getByTestId('compositor-editor').press(`${mod}+e`);
  await expect.poll(async () => (await manifest(page)).layers.length).toBe(2);
  await expect(notice).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('notice.png') });
  await expect(notice).toHaveCount(0, { timeout: 9_000 });
  await page.getByTestId('compositor-editor').press(`${mod}+z`);
  await expect.poll(async () => (await manifest(page)).layers.length).toBe(3);
  await page.getByTestId('compositor-editor').press(`${mod}+e`);
  await expect.poll(async () => (await manifest(page)).layers.length).toBe(2);
  await page.waitForTimeout(500);
  await expect(notice).toHaveCount(0);
});
