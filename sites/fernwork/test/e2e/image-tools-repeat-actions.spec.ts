import { expect, test } from '@playwright/test';
import { resetAppState } from './util';
import { closeImagePanel, openImageAction } from './image-tools-ui';

const svg = Buffer.from(`
  <svg xmlns="http://www.w3.org/2000/svg" width="120" height="80">
    <rect width="60" height="80" fill="#d62f4b"/>
    <rect x="60" width="60" height="80" fill="#2176ae"/>
  </svg>
`);

test('queues rapid repeated rotations instead of losing one action', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/image-tools');
  await page.locator('.oo-img-workbench input[type="file"]').setInputFiles({
    name: 'split.svg', mimeType: 'image/svg+xml', buffer: svg,
  });
  await expect(page.locator('.oo-img-tab-meta')).toHaveText('120x80');
  await openImageAction(page, 'Transform');
  await page.locator('.oo-img-action-panel').getByRole('button', { name: 'Rotate right' }).dblclick();
  await expect(page.locator('.oo-img-tab-meta')).toHaveText('120x80');
  await closeImagePanel(page);

  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download current image' }).click();
  const download = await pending;
  const bytes = await (await import('node:fs/promises')).readFile((await download.path())!);
  const halves = await page.evaluate(async (base64) => {
    const raw = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([raw], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    return {
      topLeft: Array.from(context.getImageData(10, 10, 1, 1).data.slice(0, 3)),
      topRight: Array.from(context.getImageData(bitmap.width - 10, 10, 1, 1).data.slice(0, 3)),
    };
  }, bytes.toString('base64'));
  expect(halves.topLeft).toEqual([33, 118, 174]);
  expect(halves.topRight).toEqual([214, 47, 75]);
});

test('a download right after a rotation contains the rotation', async ({ page }) => {
  // A large image keeps the rotation busy long enough for the download to try to overtake it.
  const big = Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="4000" height="3000">
      <rect width="2000" height="3000" fill="#d62f4b"/>
      <rect x="2000" width="2000" height="3000" fill="#2176ae"/>
    </svg>
  `);
  await resetAppState(page);
  await page.goto('/tools/image-tools');
  await page.locator('.oo-img-workbench input[type="file"]').setInputFiles({
    name: 'big.svg', mimeType: 'image/svg+xml', buffer: big,
  });
  await expect(page.locator('.oo-img-tab-meta')).toHaveText('4000x3000');
  await openImageAction(page, 'Transform');
  const pending = page.waitForEvent('download');
  // No wait in between: the download must not overtake the queued rotation.
  await page.locator('.oo-img-action-panel').getByRole('button', { name: 'Rotate right' }).click();
  await page.getByRole('button', { name: 'Download current image' }).click();
  const download = await pending;
  const bytes = await (await import('node:fs/promises')).readFile((await download.path())!);
  const size = await page.evaluate(async (base64) => {
    const raw = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([raw]));
    return { width: bitmap.width, height: bitmap.height };
  }, bytes.toString('base64'));
  expect(size).toEqual({ width: 3000, height: 4000 });
});
