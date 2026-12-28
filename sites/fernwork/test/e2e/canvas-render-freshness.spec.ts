import { expect, test } from '@playwright/test';
import { resetAppState } from './util';
import { exportVia } from './canvas-helpers';

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
});

test('Mermaid export renders the current source instead of the previous diagram', async ({ page }) => {
  await page.goto('/tools/canvas#mermaid');
  await expect(page.locator('#mermaid-preview svg')).toBeVisible({ timeout: 15_000 });
  await page.locator('#mermaid-source').fill('flowchart LR\n  Fresh --> Diagram');

  const exported = await exportVia(page, 'mermaid', 'svg', 'mermaid-fresh');
  expect(exported.bytes.toString('utf8')).toContain('Fresh');
  expect(exported.bytes.toString('utf8')).toContain('Diagram');
});

test('a failed Mermaid render clears the previously valid preview', async ({ page }) => {
  await page.goto('/tools/canvas#mermaid');
  await expect(page.locator('#mermaid-preview svg')).toBeVisible({ timeout: 15_000 });
  await page.locator('#mermaid-source').fill('this is not valid mermaid syntax');
  await page.locator('#mermaid-render').click();
  await expect(page.locator('#mermaid-render-meta')).toHaveText('Render failed');
  await expect(page.locator('#mermaid-preview svg')).toHaveCount(0);
  await expect(page.getByText('Syntax error in text')).toHaveCount(0);
  await expect(page.locator('body > [id^="doo-mermaid-"]')).toHaveCount(0);
});

test('Mind Map export renders the current source instead of the previous map', async ({ page }) => {
  await page.goto('/tools/canvas#mindmap');
  await expect(page.locator('#mindmap-preview svg')).toBeVisible({ timeout: 15_000 });
  await page.locator('#mindmap-source').fill('# Fresh Map\n## New Branch');

  const exported = await exportVia(page, 'mindmap', 'svg', 'mindmap-fresh');
  const svg = exported.bytes.toString('utf8');
  expect(svg).toContain('Fresh Map');
  expect(svg).toContain('New Branch');
});
