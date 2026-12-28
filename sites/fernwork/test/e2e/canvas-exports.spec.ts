import { test, expect } from '@playwright/test';
import { parsePdf } from './util';
import { exportVia } from './canvas-helpers';

function expectPng(bytes: Buffer) {
  expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  expect(bytes.readUInt32BE(16)).toBeGreaterThan(100);
  expect(bytes.readUInt32BE(20)).toBeGreaterThan(100);
}

test('Mind Map exports usable Markdown, SVG, PNG and PDF files', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/tools/canvas#mindmap');
  await expect(page.locator('#mindmap-render-meta')).toContainText('rendered', { timeout: 15_000 });

  const markdown = await exportVia(page, 'mindmap', 'md', 'mindmap');
  expect(markdown.bytes.toString('utf8')).toContain('# Fernwork');

  const svg = await exportVia(page, 'mindmap', 'svg', 'mindmap');
  expect(svg.bytes.toString('utf8')).toContain('<svg');

  const png = await exportVia(page, 'mindmap', 'png', 'mindmap');
  expectPng(png.bytes);

  const pdf = await exportVia(page, 'mindmap', 'pdf', 'mindmap');
  expect((await parsePdf(pdf.bytes)).getPageCount()).toBe(1);
  expect(pageErrors).toEqual([]);
});

test('Mermaid and Draw produce valid PNG and PDF downloads', async ({ page }) => {
  await page.goto('/tools/canvas#mermaid');
  await expect(page.locator('#mermaid-render-meta')).toContainText('scale', { timeout: 15_000 });
  const mermaidPng = await exportVia(page, 'mermaid', 'png', 'mermaid');
  expectPng(mermaidPng.bytes);
  const mermaidPdf = await exportVia(page, 'mermaid', 'pdf', 'mermaid');
  expect((await parsePdf(mermaidPdf.bytes)).getPageCount()).toBe(1);

  await page.goto('/tools/canvas#draw');
  await expect(page.locator('#draw-host .excalidraw')).toBeVisible({ timeout: 20_000 });
  const host = await page.locator('#draw-host').boundingBox();
  expect(host).not.toBeNull();
  await page.locator('[data-testid="toolbar-rectangle"]').check({ force: true });
  await page.mouse.move(host!.x + 360, host!.y + 220);
  await page.mouse.down();
  await page.mouse.move(host!.x + 520, host!.y + 330, { steps: 8 });
  await page.mouse.up();

  const drawPng = await exportVia(page, 'draw', 'png', 'draw');
  expectPng(drawPng.bytes);
  const drawPdf = await exportVia(page, 'draw', 'pdf', 'draw');
  expect((await parsePdf(drawPdf.bytes)).getPageCount()).toBe(1);
});
