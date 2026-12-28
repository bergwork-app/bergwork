import { expect, test } from '@playwright/test';
import { openImageMode } from './image-tools-ui';
import { openImage, readView, settledView } from './image-tools-touch';

// Phone stage (owner feedback 2026-10-22): nothing permanently covers the photo. The floating zoom pill used to sit
// on the fitted photo's bottom-right corner, right where the crop handle is.

const PHONE = { viewport: { width: 390, height: 664 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };

test('the fitted photo and its crop handles stay clear of the zoom pill', async ({ browser }) => {
  const context = await browser.newContext(PHONE);
  const page = await context.newPage();
  await openImage(page, 3000, 4000);
  const canvas = (await page.locator('.oo-img-canvas').boundingBox())!;
  const pill = page.locator('.oo-img-zoom');
  const photoBottom = async () => {
    const view = await settledView(page);
    return canvas.y + view.y + 4000 * view.scale;
  };
  await expect(pill).toBeVisible();
  expect(await photoBottom()).toBeLessThanOrEqual((await pill.boundingBox())!.y);

  const panel = await openImageMode(page, 'Edit');
  await panel.getByRole('button', { name: 'Crop', exact: true }).click();
  await expect(page.locator('.oo-img-canvas')).toHaveAttribute('data-crop', /./);
  await expect(pill).toBeVisible();
  await page.waitForTimeout(300);
  expect(await photoBottom()).toBeLessThanOrEqual((await pill.boundingBox())!.y);
  expect((await readView(page)).scale, 'the photo still gets the room').toBeGreaterThan(0.06);
  await context.close();
});

test('the empty state on a phone talks about tapping, not dropping or pasting', async ({ browser }) => {
  const context = await browser.newContext(PHONE);
  const page = await context.newPage();
  await page.goto('/tools/image-tools');
  const zone = page.locator('.oo-img-dropzone');
  await expect(zone).toBeVisible();
  await expect(zone.getByText('or drop them here')).toBeHidden();
  await expect(zone.getByText('JPG, PNG, WebP, HEIC and more')).toBeVisible();
  expect((await zone.boundingBox())!.height).toBeLessThanOrEqual(160);
  await context.close();
});
