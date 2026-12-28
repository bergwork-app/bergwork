// Empty viewers: on phones a compact card that says "Choose a file" (nothing can be dragged there) instead of a
// "Drag & drop … or browse" box filling the screen; with a mouse the drag hint stays. Markdown's empty state offers
// the blank document its old text promised (a click on the card opened the file picker instead).
import { test, expect, type Page } from '@playwright/test';

const viewers = ['markdown', 'svg', 'dxf', 'shape', 'ifc', 'stl', 'pointcloud', 'database'];

async function go(page: Page, hash: string) {
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch { /* ignore */ } });
  await page.goto(`/tools/viewers#${hash}`);
}

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

  for (const v of viewers) {
    test(`${v}: compact empty state with touch wording`, async ({ page }) => {
      await go(page, v);
      const zone = page.locator(`#tab-${v} .gv-empty .dropzone`);
      await expect(zone).toBeVisible();
      await expect(zone).toContainText(/Choose a/);
      await expect(zone.getByText(/Drag & drop/)).toBeHidden();
      expect((await zone.boundingBox())!.height).toBeLessThan(220);
    });
  }
});

test('desktop keeps the drag & drop hint', async ({ page }) => {
  await go(page, 'dxf');
  const zone = page.locator('#tab-dxf .gv-empty .dropzone');
  await expect(zone.getByText(/Drag & drop file here or/)).toBeVisible();
  await expect(zone.getByText('Choose a file')).toBeHidden();
});

test('Markdown: "Blank document" opens an empty editor', async ({ page }) => {
  await go(page, 'markdown');
  await page.locator('#tab-markdown').getByRole('button', { name: 'Blank document' }).click();
  await expect(page.locator('#mdv-editor')).toBeVisible();
  await expect(page.locator('#mdv-editor')).toHaveValue('');
});
