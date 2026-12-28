import { expect, test } from '@playwright/test';
import { resetAppState } from './util';
import { chooseImageTool, openImageAction, openImageMode } from './image-tools-ui';

async function openFixture(page, name = 'img-red.png') {
  await resetAppState(page);
  await page.goto('/tools/image-tools');
  await expect(page.locator('.oo-img-workbench')).toBeVisible();
  await page.locator('.oo-img-workbench input[type="file"]').setInputFiles(`test/fixtures/images/${name}`);
  await expect(page.locator('.oo-img-tab:not(.oo-img-tab-add)')).toHaveCount(1);
}

test.describe('Image Tools document history', () => {
  test('undo and reset include text and shape layers', async ({ page }) => {
    await openFixture(page);
    const canvas = page.locator('.oo-img-canvas');
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();

    await chooseImageTool(page, 'Text');
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.locator('.oo-img-inline-text').fill('Undo me');
    await page.locator('.oo-img-inline-text').press('Control+Enter');
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();

    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await openImageAction(page, 'Layers');
    await expect(page.locator('.oo-img-layer-row')).toHaveCount(1);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect(page.locator('.oo-img-layer-row')).toHaveCount(2);

    await chooseImageTool(page, 'Brush');
    const paintBox = await canvas.boundingBox();
    await page.mouse.move(paintBox!.x + paintBox!.width * 0.45, paintBox!.y + paintBox!.height * 0.45);
    await page.mouse.down();
    await page.mouse.move(paintBox!.x + paintBox!.width * 0.55, paintBox!.y + paintBox!.height * 0.55, { steps: 4 });
    await page.mouse.up();
    await openImageAction(page, 'Export');
    await page.getByRole('button', { name: 'Reset active' }).click();
    await page.locator('.oo-dialog-overlay').getByRole('button', { name: 'Reset', exact: true }).click();
    await openImageAction(page, 'Layers');
    await expect(page.locator('.oo-img-layer-row')).toHaveCount(1);
  });

  test('resize resets crop bounds to the resized image', async ({ page }) => {
    await openFixture(page);
    await openImageAction(page, 'Resize');
    const panel = page.locator('.oo-img-action-panel');
    await panel.getByText('Width', { exact: true }).locator('..').locator('input').fill('40');
    await page.getByRole('button', { name: 'Apply resize' }).click();
    await expect(page.locator('.oo-img-tab-meta')).toHaveText('40x40');
    await chooseImageTool(page, 'Crop');
    await expect(page.locator('.oo-img-inspector-note')).toHaveText('32x32 px');
  });

  test('mobile exposes every canvas tool and keeps the notice above controls', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/tools/image-tools');
    await page.locator('.oo-img-workbench input[type="file"]').setInputFiles('test/fixtures/images/img-red.png');
    await expect(page.locator('.oo-img-tab:not(.oo-img-tab-add)')).toHaveCount(1);
    // Every canvas tool is one tap away: Crop in Edit, the rest in Markup.
    const markup = await openImageMode(page, 'Markup');
    const tools = markup.getByRole('group', { name: 'Markup tools' });
    for (const tool of ['Select', 'Pan', 'Brush', 'Pencil', 'Eraser', 'Fill', 'Pick', 'Text', 'Shape']) {
      await expect(tools.getByRole('button', { name: tool, exact: true })).toBeVisible();
    }
    await tools.getByRole('button', { name: 'Shape', exact: true }).click();
    await expect(markup.getByLabel('Tool options').getByText('Shape', { exact: true })).toBeVisible();
    const edit = await openImageMode(page, 'Edit');
    await expect(edit.getByRole('button', { name: 'Crop', exact: true })).toBeVisible();
    const positions = await page.evaluate(() => {
      const notice = document.querySelector('.oo-consent-notice')?.getBoundingClientRect();
      const controls = [...document.querySelectorAll('.oo-img-dock, .oo-img-inspector, .oo-img-tabbar')]
        .map((element) => element.getBoundingClientRect())
        .filter((rect) => rect.height > 0);
      return { noticeBottom: notice?.bottom || 0, controlsTop: Math.min(...controls.map((rect) => rect.top), innerHeight) };
    });
    expect(positions.noticeBottom).toBeLessThanOrEqual(positions.controlsTop + 1);
  });
});
