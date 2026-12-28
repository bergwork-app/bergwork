import { expect, test, type Page } from '@playwright/test';
import { createCanvas } from '@napi-rs/canvas';
import { resetAppState } from './util';
import { expectActiveImage, filmstrip, openImageAction, openImageMode } from './image-tools-ui';

function imageBuffer(width: number, height: number, color: string) {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = color;
  context.fillRect(0, 0, width, height);
  return canvas.toBuffer('image/png');
}

async function openTwoImages(page: Page) {
  await resetAppState(page);
  await page.goto('/tools/image-tools');
  await page.locator('.oo-img-workbench input[type="file"]').setInputFiles([
    { name: 'landscape.png', mimeType: 'image/png', buffer: imageBuffer(640, 360, '#15803d') },
    { name: 'portrait.png', mimeType: 'image/png', buffer: imageBuffer(300, 500, '#2563eb') },
  ]);
  await expect(filmstrip(page).getByRole('option')).toHaveCount(2);
  await expectActiveImage(page, 'landscape.png');
}

test.describe('Image Tools workbench shell', () => {
  test('uses a frame bar, a docked panel and a filmstrip that never cover the canvas', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openTwoImages(page);

    const top = page.getByRole('toolbar', { name: 'Image document controls' });
    await expect(top).toBeVisible();
    await expect(page.locator('.oo-img-topbar, .oo-img-toolbar, .oo-img-docbar, .oo-img-hud')).toHaveCount(0);
    await expect(top.getByRole('tab')).toHaveText(['Edit', 'Markup', 'Resize', 'Compress', 'Inspect', 'Export']);

    // Filmstrip = the document switcher: name, pixel size and file size per image, plus "Open images…".
    const strip = filmstrip(page);
    await expect(strip.getByRole('option').first()).toHaveAccessibleName(/landscape\.png, 640x360, .*(KB|B)/);
    await expect(strip.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
    await expect(strip.getByRole('button', { name: 'Open images…' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Image navigation' })).toHaveCount(0);

    const panel = await openImageAction(page, 'Resize');
    await expect(panel).toContainText('Apply resize');
    const canvasBox = (await page.locator('.oo-img-stage').boundingBox())!;
    const panelBox = (await panel.boundingBox())!;
    const dockBox = (await page.locator('.oo-img-dock').boundingBox())!;
    const topBox = (await top.boundingBox())!;
    // Docked, not floating: the panel sits right of the stage, the dock below, the frame bar above.
    expect(panelBox.x).toBeGreaterThanOrEqual(canvasBox.x + canvasBox.width - 1);
    expect(dockBox.y).toBeGreaterThanOrEqual(canvasBox.y + canvasBox.height - 1);
    expect(topBox.y + topBox.height).toBeLessThanOrEqual(canvasBox.y + 1);
    expect(dockBox.y + dockBox.height).toBeLessThanOrEqual(900);

    await top.getByRole('button', { name: 'More image actions' }).click();
    const more = page.getByRole('group', { name: 'More image actions' });
    await expect(more.getByRole('button', { name: 'Rotate left' })).toBeVisible();
    await expect(more.getByRole('button', { name: 'Fullscreen' })).toBeVisible();
    await expect(more.getByRole('button', { name: 'Download all as ZIP' })).toBeVisible();
    // G4: the trigger toggles the menu closed again.
    await top.getByRole('button', { name: 'More image actions' }).click();
    await expect(more).toHaveCount(0);
  });

  test('phone keeps frame bar, filmstrip and tab bar inside the screen without horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openTwoImages(page);

    const top = page.getByRole('toolbar', { name: 'Image document controls' });
    await expect(top.getByRole('button', { name: 'Undo' })).toBeVisible();
    await expect(top.getByRole('button', { name: 'Compare' })).toBeVisible();
    await expect(page.getByRole('tablist', { name: 'Image tools' }).getByRole('tab')).toHaveCount(6);
    await expect(filmstrip(page).getByRole('option')).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Download current image' })).toBeVisible();

    const overflow = await page.evaluate(() => Math.max(
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
      document.body.scrollWidth - document.body.clientWidth,
    ));
    expect(overflow).toBeLessThanOrEqual(1);
    for (const selector of ['.oo-img-framebar', '.oo-img-dock', '.oo-img-tabbar']) {
      const box = await page.locator(selector).boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(390);
      expect(box!.y + box!.height).toBeLessThanOrEqual(844);
    }

    const inspect = await openImageMode(page, 'Inspect');
    await expect(inspect.getByRole('button', { name: 'Extract text', exact: true })).toBeAttached();
    await top.getByRole('button', { name: 'More image actions' }).click();
    const more = page.getByRole('group', { name: 'More image actions' });
    await expect(more.getByRole('button', { name: 'Rotate left' })).toBeVisible();
    await expect(more.getByRole('button', { name: 'Fullscreen' })).toBeVisible();
  });
});
