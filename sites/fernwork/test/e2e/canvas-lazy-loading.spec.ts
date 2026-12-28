import { test, expect } from '@playwright/test';
import { exportVia } from './canvas-helpers';

test('Canvas initializes only the active editor', async ({ page }) => {
  await page.goto('/tools/canvas#mindmap');
  await expect(page.locator('#mindmap-render-meta')).toContainText('rendered', { timeout: 15_000 });

  expect(await page.locator('#tab-draw').evaluate(element => element.childElementCount)).toBe(0);
  expect(await page.locator('#tab-mermaid').evaluate(element => element.childElementCount)).toBe(0);
  const resources = await page.evaluate(() => performance.getEntriesByType('resource').map(entry => entry.name));
  expect(resources.some(url => url.includes('/vendor/excalidraw/'))).toBe(false);

  await page.evaluate(() => { location.hash = '#draw'; });
  await expect(page.locator('#draw-host .excalidraw')).toBeVisible({ timeout: 20_000 });
});

test('Excalidraw font subsetting uses its dedicated worker chunk', async ({ page }) => {
  const messages: string[] = [];
  const requests: string[] = [];
  page.on('console', message => messages.push(message.text()));
  page.on('request', request => requests.push(request.url()));
  await page.goto('/tools/canvas#draw');
  await expect(page.locator('#draw-host .excalidraw')).toBeVisible({ timeout: 20_000 });

  const host = await page.locator('#draw-host').boundingBox();
  expect(host).not.toBeNull();
  await page.locator('[data-testid="toolbar-text"]').check({ force: true });
  await page.mouse.click(host!.x + 500, host!.y + 300);
  await page.keyboard.type('Worker text');
  await page.keyboard.press('Control+Enter');
  await exportVia(page, 'draw', 'svg', 'worker');

  expect(requests.some(url => url.includes('subset-worker.chunk-'))).toBe(true);
  expect(messages.some(message => message.includes('falling back to the main thread'))).toBe(false);
});
