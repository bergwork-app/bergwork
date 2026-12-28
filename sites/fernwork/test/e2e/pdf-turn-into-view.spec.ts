import { test, expect } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';
import { writeFileSync } from 'node:fs';
import { gotoEditor, openPdf, shippedDefaults, waitIdle } from './support/editor';
import { closeToolsDrawer, openPagesPanel } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any) });

for (const width of [1000, 390]) test('a sheet that fits only after a quarter turn comes into view at ' + width, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 760 });
  if (width === 390) await page.addInitScript(() => localStorage.setItem('oo-theme', 'dark'));
  const document = await PDFDocument.create();
  const [w, h] = width === 390 ? [540, 300] : [595, 842];
  const sample = document.addPage([w, h]);
  sample.drawRectangle({ x: 14, y: 14, width: w - 28, height: h - 28, borderWidth: 2, borderColor: rgb(0, 0, 0), color: rgb(1, 1, 1) });
  sample.drawText('Top', { x: 28, y: h - 47 });
  const file = info.outputPath('page.pdf');
  writeFileSync(file, await document.save());
  await gotoEditor(page);
  await openPdf(page, file);
  const surface = page.locator('.oo-pdf-page-surface').first();
  const bounds = () => surface.evaluate(sheet => {
    const rect = sheet.getBoundingClientRect();
    const view = sheet.closest('.oo-pdf-viewport')!.getBoundingClientRect();
    return { x: (rect.left + rect.right - view.left - view.right) / 2, above: rect.top - view.top,
      below: view.bottom - rect.bottom, w: rect.width, h: rect.height };
  });
  const before = await bounds();
  await openPagesPanel(page);
  await page.getByRole('button', { name: 'Rotate all right', exact: true }).click();
  await expect.poll(async () => (await bounds()).w > (await bounds()).h).toBe(w < h);
  await waitIdle(page);
  await closeToolsDrawer(page);
  await expect.poll(async () => {
    const b = await bounds();
    return Math.max(Math.abs(b.x), -b.above, -b.below);
  }, { timeout: 5000 }).toBeLessThan(6);
  await page.screenshot({ path: info.outputPath('centered.png') });
  if (width === 1000) expect(Math.abs((await bounds()).w - before.h)).toBeLessThan(2);
});
