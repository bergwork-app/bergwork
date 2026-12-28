import { expect, test } from '@playwright/test';
import JSZip from 'jszip';
import { readFileSync } from 'node:fs';
import { resetAppState } from './util';
import { closeImagePanel, openImageAction } from './image-tools-ui';

const svg = Buffer.from(`
  <svg xmlns="http://www.w3.org/2000/svg" width="40" height="30">
    <rect width="40" height="30" fill="#15803d"/>
  </svg>
`);

async function openSameBaseNames(page) {
  await resetAppState(page);
  await page.goto('/tools/image-tools');
  await page.locator('.oo-img-workbench input[type="file"]').setInputFiles([
    { name: 'photo.png', mimeType: 'image/svg+xml', buffer: svg },
    { name: 'photo.jpg', mimeType: 'image/svg+xml', buffer: svg },
  ]);
  await expect(page.locator('.oo-img-tab:not(.oo-img-tab-add)')).toHaveCount(2);
}

async function zipNames(download) {
  const path = await download.path();
  const zip = await JSZip.loadAsync(readFileSync(path!));
  return Object.keys(zip.files).sort();
}

test.describe('Image Tools ZIP filenames', () => {
  test('keeps every same-base image in export and compression ZIPs', async ({ page }) => {
    await openSameBaseNames(page);
    await openImageAction(page, 'Export');
    let pending = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download all ZIP' }).click();
    expect(await zipNames(await pending)).toEqual(['photo (2).png', 'photo.png']);

    await closeImagePanel(page);
    await openImageAction(page, 'Compress');
    pending = page.waitForEvent('download');
    await page.getByRole('button', { name: 'ZIP all' }).click();
    expect(await zipNames(await pending)).toEqual(['photo (2).jpg', 'photo.jpg']);
  });
});
