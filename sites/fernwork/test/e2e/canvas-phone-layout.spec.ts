// Canvas on phones: the board is full-bleed (no gutter and card corners eating the width), and a big mind map's
// fit keeps its labels readable, starting at the root, instead of shrinking the whole map to a few pixels.
import { test, expect } from '@playwright/test';

test.use({ viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

const BIG = '# Project\n' + Array.from({ length: 8 }, (_, i) => `## Branch ${i}\n`
  + Array.from({ length: 5 }, (_, j) => `- Leaf item number ${j} of branch ${i}\n`).join('')).join('');

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch { /* ignore */ } });
});

test('the board uses the full phone width', async ({ page }) => {
  await page.goto('/tools/canvas#draw');
  const ws = page.locator('#tab-draw .fb-workspace');
  await expect(ws).toBeVisible();
  const box = (await ws.boundingBox())!;
  expect(box.x).toBeLessThanOrEqual(0.5);
  expect(box.width).toBeGreaterThanOrEqual(389);
});

test('a big mind map fits at a readable size, root in view', async ({ page }) => {
  await page.goto('/tools/canvas#mindmap');
  const source = page.locator('#mindmap-source');
  await page.locator('#tab-mindmap .fb-paneswitch .fw-seg__opt').first().tap();
  await source.fill(BIG);
  await page.locator('#tab-mindmap .fb-paneswitch .fw-seg__opt').nth(1).tap();
  const label = page.locator('#tab-mindmap svg foreignObject div', { hasText: 'Branch 3' }).first();
  await expect(label).toBeVisible();
  await page.locator('#mindmap-fit').tap();
  await page.waitForTimeout(600);
  // Label box height: ~9 px when the whole map was squeezed into the phone width, 16 px (20 px line × 0.8) now.
  expect(await label.evaluate((e) => e.getBoundingClientRect().height)).toBeGreaterThanOrEqual(12);
  const stage = (await page.locator('#tab-mindmap .fb-pane--preview').boundingBox())!;
  const root = (await page.locator('#tab-mindmap svg foreignObject div', { hasText: /^Project$/ }).first().boundingBox())!;
  expect(root.x).toBeGreaterThanOrEqual(stage.x - 1);
  expect(root.y).toBeGreaterThan(stage.y);
  expect(root.y + root.height).toBeLessThan(stage.y + stage.height);
});
