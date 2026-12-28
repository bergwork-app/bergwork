import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { resetAppState } from './util';
import { openImageAction } from './image-tools-ui';
import { quadrants } from './image-tools-touch';

async function openPayload(page: Page, payload: string | { name: string; mimeType: string; buffer: Buffer }) {
  await resetAppState(page);
  await page.goto('/tools/image-tools');
  await expect(page.locator('.oo-img-empty')).toBeVisible();
  await page.locator('.oo-img-workbench input[type="file"]').setInputFiles(payload);
  await expect(page.locator('.oo-img-tab:not(.oo-img-tab-add)')).toHaveCount(1);
}

async function openAction(page: Page, name: string) {
  await openImageAction(page, name);
}

test.describe('Image Tools export and compression', () => {
  test('previews before/after and targets a lossy file size', async ({ page }) => {
    const cells = Array.from({ length: 30 * 20 }, (_, index) => {
      const x = (index % 30) * 20;
      const y = Math.floor(index / 30) * 20;
      const color = `hsl(${(index * 137) % 360} 80% 50%)`;
      return `<rect x="${x}" y="${y}" width="20" height="20" fill="${color}"/>`;
    }).join('');
    const buffer = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400">${cells}</svg>`);
    await openPayload(page, { name: 'grid.svg', mimeType: 'image/svg+xml', buffer });
    await openAction(page, 'Compress');
    await page.getByText('Target size (KB, optional)').locator('..').locator('input').fill('20');
    const preview = page.locator('.oo-img-output-preview');
    await expect(preview.getByAltText('Before export')).toBeVisible();
    await expect(preview.getByAltText('Export preview')).toBeVisible({ timeout: 15_000 });
    await expect(preview).toContainText('Quality');

    const downloadPromise = page.waitForEvent('download');
    await page.getByLabel('Image tools', { exact: true }).getByRole('button', { name: 'Download', exact: true }).click();
    const download = await downloadPromise;
    const path = await download.path();
    expect(download.suggestedFilename()).toBe('grid.jpg');
    expect(readFileSync(path!).byteLength).toBeLessThanOrEqual(20 * 1024);
  });

  test('can preserve an untouched original byte for byte', async ({ page }) => {
    const source = resolve('test/fixtures/images/img-red.png');
    await openPayload(page, source);
    await openAction(page, 'Export');
    await page.getByText('ICC / EXIF').locator('..').locator('select').selectOption('preserve');
    await expect(page.locator('.oo-img-output-preview')).toContainText('Original metadata kept');

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download active' }).click();
    const download = await downloadPromise;
    const path = await download.path();
    expect(readFileSync(path!)).toEqual(readFileSync(source));
  });

  test('an untouched PNG downloads without metadata at its own size instead of a larger re-encode', async ({ page }) => {
    // A real-looking PNG with a text chunk (as cameras and editors write) right after IHDR.
    const base = quadrants(1600, 1200);
    const text = Buffer.concat([Buffer.from('Comment'), Buffer.from([0]), Buffer.from('private note')]);
    const textChunk = Buffer.alloc(12 + text.length);
    textChunk.writeUInt32BE(text.length, 0);
    textChunk.write('tEXt', 4, 'latin1');
    text.copy(textChunk, 8);
    const png = Buffer.concat([base.subarray(0, 33), textChunk, base.subarray(33)]);
    await openPayload(page, { name: 'photo.png', mimeType: 'image/png', buffer: png });
    await openAction(page, 'Export');
    await expect(page.locator('.oo-img-output-preview')).not.toContainText('Original metadata kept');

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download active' }).click();
    const download = await downloadPromise;
    const out = readFileSync((await download.path())!);
    expect(download.suggestedFilename()).toBe('photo.png');
    expect(out.includes(Buffer.from('private note'))).toBe(false);
    expect(out.byteLength).toBe(base.byteLength);
  });

  test('hides meaningless quality controls for lossless PNG', async ({ page }) => {
    await openPayload(page, resolve('test/fixtures/images/img-red.png'));
    await openAction(page, 'Compress');
    await page.getByText('Format').locator('..').locator('select').selectOption('image/png');
    await expect(page.locator('.oo-img-action-panel')).toContainText('PNG is lossless');
    await expect(page.locator('.oo-img-action-panel label', { hasText: 'Quality' })).toHaveCount(0);
  });
});
