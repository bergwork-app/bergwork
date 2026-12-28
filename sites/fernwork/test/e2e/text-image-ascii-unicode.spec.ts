import { test, expect } from '@playwright/test';
import { resetAppState } from './util';

// 1 × 1 opaque white PNG.
const WHITE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2n3cAAAAASUVORK5CYII=',
  'base64',
);

test('uses whole Unicode characters from a custom image-to-ASCII ramp', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/text-tools#image-ascii');
  await page.locator('#asc-img-cols').fill('20');
  await page.locator('#asc-img-ramp').selectOption('custom');
  await page.locator('#asc-img-custom').fill('👩‍💻');
  await page.locator('#asc-img-file').setInputFiles({ name: 'white.png', mimeType: 'image/png', buffer: WHITE_PNG });

  // The picture is decoded and drawn asynchronously: wait for the finished preview, not the first read.
  const preview = page.locator('#asc-img-preview');
  await expect.poll(async () => (await preview.textContent())?.trim().split('\n').length ?? 0).toBe(10);
  const output = await preview.textContent();
  const lines = output?.trim().split('\n') ?? [];
  expect(lines).toHaveLength(10);
  expect(lines.every(line => line === '👩‍💻'.repeat(20))).toBe(true);
  expect(output).not.toContain('�');
});
