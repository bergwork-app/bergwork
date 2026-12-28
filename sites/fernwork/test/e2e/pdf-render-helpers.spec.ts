import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName } from 'pdf-lib';
import { clickZoom, openPdfTools, uploadPdf } from './util';

// Slow tiles of a dense page bring in helper workers.

async function densePage(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([800, 800]);
  const lines: string[] = [];
  // Lines across the whole page, so that every tile has to rasterize all of them.
  for (let index = 0; index < 40_000; index += 1) {
    lines.push(`0.${(index % 8) + 1} 0.3 0.6 RG 0 ${(index * 53) % 800} m 800 ${(index * 37) % 800} l S`);
  }
  const stream = document.context.register(document.context.flateStream(lines.join('\n')));
  page.node.set(PDFName.of('Contents'), stream);
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

test('dense tiles are shared with helpers', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    Object.defineProperty(navigator, 'hardwareConcurrency', { configurable: true, value: 8 });
    Object.defineProperty(navigator, 'deviceMemory', { configurable: true, value: 8 });
  });
  const source = testInfo.outputPath('dense.pdf');
  await densePage(source);
  await openPdfTools(page, 'document');
  await uploadPdf(page, source);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  for (let step = 0; step < 14; step += 1) await clickZoom(page, 'in');
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfRenderHelpers?.size ?? -1), { timeout: 30_000 })
    .toBeGreaterThan(0);
  const pan = async () => page.evaluate(() => {
    const viewport = document.querySelector('.oo-pdf-viewport') as HTMLElement;
    viewport.scrollLeft += 700;
    if (viewport.scrollLeft + viewport.clientWidth >= viewport.scrollWidth - 8) viewport.scrollLeft = 0;
    viewport.scrollTop += 500;
    if (viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 8) viewport.scrollTop = 0;
  });
  await expect.poll(async () => {
    await pan();
    await page.waitForTimeout(1500);
    return page.evaluate(() => Number((window as any).__fernworkPdfRenderHelpers?.rendered ?? 0));
  }, { timeout: 120_000, intervals: [500] }).toBeGreaterThan(0);
});
