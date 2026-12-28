import { test, expect } from '@playwright/test';
import { exportVia } from './canvas-helpers';

test('Draw exports and reopens an official editable Excalidraw scene', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  await page.goto('/tools/canvas#draw');
  await expect(page.locator('#draw-host .excalidraw')).toBeVisible({ timeout: 20_000 });

  const host = await page.locator('#draw-host').boundingBox();
  expect(host).not.toBeNull();
  await page.locator('[data-testid="toolbar-rectangle"]').check({ force: true });
  await page.mouse.move(host!.x + 360, host!.y + 220);
  await page.mouse.down();
  await page.mouse.move(host!.x + 520, host!.y + 330, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('#draw-status')).toContainText('1 object');

  const exported = await exportVia(page, 'draw', 'scene', 'canvas-scene');
  expect(exported.name).toMatch(/\.excalidraw$/);
  const scene = JSON.parse(exported.bytes.toString('utf8'));
  expect(scene).toMatchObject({ type: 'excalidraw', version: 2 });
  expect(scene.elements).toHaveLength(1);
  expect(scene.appState.collaborators).toBeUndefined();

  await page.reload();
  await expect(page.locator('#draw-host .excalidraw')).toBeVisible({ timeout: 20_000 });
  await page.locator('#draw-file').setInputFiles({
    name: exported.name,
    mimeType: 'application/json',
    buffer: exported.bytes,
  });
  await expect(page.locator('#draw-status')).toContainText('1 object');
  await expect(page.locator('.toast, .oo-toast').last()).toContainText('scene opened');
  expect(pageErrors).toEqual([]);
});

test('Draw still opens legacy Fernwork scene files', async ({ page }) => {
  await page.goto('/tools/canvas#draw');
  await expect(page.locator('#draw-host .excalidraw')).toBeVisible({ timeout: 20_000 });
  await page.locator('#draw-file').setInputFiles({
    name: 'legacy.fernwork-draw.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      type: 'fernwork-draw',
      version: 1,
      elements: [],
      appState: { collaborators: {} },
      files: {},
    })),
  });
  await expect(page.locator('.toast, .oo-toast').last()).toContainText('scene opened');
  await expect(page.locator('#draw-status')).toContainText('0 objects');
});
