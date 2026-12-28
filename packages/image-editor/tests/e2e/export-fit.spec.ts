import { expect, test } from '@playwright/test';
import { mountForTest } from './helpers';

for (const [width, height] of [[320, 480], [480, 320], [24, 960]] as const) {
  test(`export preview contains the entire ${width} × ${height} document`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await mountForTest(page);
    await page.evaluate(async ({ width, height }) => {
      const w = window as any;
      await w.__handle.newProject({ name: 'Preview', width, height });
      const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);
      const { Raster } = await load('/src/core/raster.ts');
      const data = new Uint8Array(width * height * 4).fill(255);
      w.__editorForTests.session.insertRaster(Raster.fromPixels(width, height, 4, data), 'Photo');
    }, { width, height });
    await page.getByTestId('toolbar-export').click();
    const image = page.getByTestId('export-preview-image');
    await expect(image).toBeVisible();
    await image.evaluate((img: HTMLImageElement) => img.decode());
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      await page.setViewportSize(viewport);
      expect(await image.evaluate((img: HTMLImageElement) => {
        const pane = img.parentElement!.getBoundingClientRect();
        const rect = img.getBoundingClientRect();
        return getComputedStyle(img).objectFit === 'contain' && rect.width > 0 && rect.height > 0
          && rect.top >= pane.top && rect.left >= pane.left && rect.right <= pane.right && rect.bottom <= pane.bottom;
      }), JSON.stringify(viewport)).toBe(true);
    }
  });
}
