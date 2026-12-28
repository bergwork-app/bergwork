import { expect, test } from '@playwright/test';
import { decodePngRGBA } from '../../src/io/png';
import { importThroughMenu, manifest, mountForTest, solidPng } from './helpers';

test('adjustment tracks remain visible when the theme removes control borders', async ({ page }) => {
  await mountForTest(page);
  await page.getByTestId('createCanvas').click();
  await importThroughMenu(page, [{ name: 'gray.png', mimeType: 'image/png', buffer: solidPng(60, 60, [100, 100, 100, 255]) }]);
  await expect.poll(async () => (await manifest(page)).layers.length).toBe(2);
  await page.addStyleTag({ content: '.fw-image-editor { --bw-border-strong: transparent !important; }' });
  await page.getByTestId('compositor-editor').press(process.platform === 'darwin' ? 'Meta+u' : 'Control+u');
  const sliders = page.getByTestId('adjustment-panel').locator('input[type=range]');
  await expect(sliders).toHaveCount(3);
  for (const slider of await sliders.all()) {
    const { width, height, data } = decodePngRGBA(await slider.screenshot());
    // Sample past the thumb, comparing the track to the surrounding panel.
    const pixel = (y: number) => (Math.floor(y * height) * width + Math.floor(0.8 * width)) * 4;
    const bg = pixel(0.15);
    const track = pixel(0.5);
    expect(Math.abs(data[track]! - data[bg]!)).toBeGreaterThan(30);
  }
});
