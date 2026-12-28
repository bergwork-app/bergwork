import { test, expect, type Page } from '@playwright/test';
import { resetAppState } from './util';
import { versionCount } from './canvas-helpers';

async function drawRectangle(page: Page) {
  const host = await page.locator('#draw-host').boundingBox();
  expect(host).not.toBeNull();
  await page.locator('[data-testid="toolbar-rectangle"]').check({ force: true });
  await page.mouse.move(host!.x + 380, host!.y + 220);
  await page.mouse.down();
  await page.mouse.move(host!.x + 520, host!.y + 340, { steps: 8 });
  await page.mouse.up();
}

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/canvas#draw');
  await expect(page.locator('#draw-host .excalidraw')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#tab-draw [data-board-status]')).toHaveText('Saved', { timeout: 15_000 });
});

test('Reset Scene can be undone with the Undo button and keeps a restorable version', async ({ page }) => {
  const draw = page.locator('#tab-draw');
  await drawRectangle(page);
  await expect(page.locator('#draw-status')).toContainText('1 object');
  await expect(draw.locator('[data-board-status]')).toHaveText('Saved', { timeout: 5_000 });
  const versionsBefore = await versionCount(page, 'draw');

  await page.locator('#draw-clear').click();
  await expect(page.locator('#draw-status')).toContainText('0 objects');
  // A version holding the drawing is stored before the board is cleared.
  await expect(draw.locator('[data-board-status]')).toHaveText('Saved', { timeout: 5_000 });
  expect(await versionCount(page, 'draw')).toBe(versionsBefore + 1);

  await page.locator('[data-testid="button-undo"]').first().click();
  await expect(page.locator('#draw-status')).toContainText('1 object');
});

test('Reset Scene can be undone with Ctrl+Z on the canvas', async ({ page }) => {
  await drawRectangle(page);
  await expect(page.locator('#draw-status')).toContainText('1 object');
  await page.locator('#draw-clear').click();
  await expect(page.locator('#draw-status')).toContainText('0 objects');
  // Straight after clicking Reset Scene, without clicking back into the canvas.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('#draw-status')).toContainText('1 object');
});
