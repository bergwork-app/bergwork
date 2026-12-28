import { expect, test } from '@playwright/test';
import { exportedPixels, mountForTest } from './helpers';

test('the first stroke counts even when it is painted before the brush has loaded', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/app/paintingFeature.tsx*', async (route) => { await held; await route.continue(); });
  await mountForTest(page);
  await page.getByTestId('widthInput').fill('100');
  await page.getByTestId('heightInput').fill('100');
  await page.getByTestId('createCanvas').click();
  await page.getByTestId('tool-brush').click();
  const pane = (await page.getByTestId('canvas-pane').boundingBox())!;
  const x = pane.x + pane.width / 2, y = pane.y + pane.height / 2;
  await page.mouse.move(x - 30, y);
  await page.mouse.down();
  await page.mouse.move(x + 30, y, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByLabel('Size', { exact: true })).toHaveCount(0);
  release();
  await expect(page.getByLabel('Size', { exact: true })).toBeVisible();
  await expect.poll(async () => (await exportedPixels(page)).data.slice((50 * 100 + 50) * 4, (50 * 100 + 50) * 4 + 4)).toEqual([0, 0, 0, 255]);
});
