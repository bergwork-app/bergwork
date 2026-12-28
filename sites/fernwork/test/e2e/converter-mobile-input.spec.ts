import { test, expect } from '@playwright/test';

test.describe('Converter mobile file input compatibility', () => {
  test('accepts Android gallery-style video files by MIME when filename has no extension', async ({ page }) => {
    await page.goto('/tools/mp4-to-mp3');
    await page.locator('#tab-video input[type="file"]').setInputFiles({
      name: 'gallery-pick',
      mimeType: 'video/mp4',
      buffer: Buffer.from('not-a-real-mp4'),
    });

    await expect(page.locator('#video-workbench')).toBeVisible();
    await expect(page.locator('#video-file-name')).toHaveText('gallery-pick');
    await expect(page.locator('#video-preview-error')).toBeVisible();
  });
});
