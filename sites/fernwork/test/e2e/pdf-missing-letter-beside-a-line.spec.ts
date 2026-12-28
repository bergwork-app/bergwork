// A letter the font lacks, typed into an underlined line and let go at once, before the shaper for the other font has loaded:
// the change failed ("Complex text shaper is not initialized", 2026-12-23). The file must hold the letter.
import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, rgb } from 'pdf-lib';
import { openPdfTools, uploadPdf } from './util';

test('Ü typed into an underlined line of a subset font and let go at once is in the saved file', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const doc = await PDFDocument.load(readFileSync(new URL('../fixtures/text-edit/no-space-glyph.pdf', import.meta.url)));
  doc.getPage(0).drawLine({ start: { x: 60, y: 634 }, end: { x: 420, y: 634 }, thickness: 1, color: rgb(0, 0, 0) });
  const fixture = testInfo.outputPath('underlined.pdf');
  writeFileSync(fixture, await doc.save());
  let held = 0;
  let release = () => {};
  const released = new Promise<void>(resolve => { release = resolve; });
  await page.route(/harfbuzz/u, async route => { held += 1; await released; await route.continue(); });
  // The request for what belongs to the line, with the faces for the missing letter: the shaper arrives only after it left.
  await page.addInitScript(() => {
    const w = window as any;
    const Native = window.Worker;
    window.Worker = class extends Native {
      postMessage(message: any, ...rest: any[]) {
        if (message?.type === 'lineCompanions' && message.payload?.fontSupplement) w.__asked = (w.__asked || 0) + 1;
        return (super.postMessage as any)(message, ...rest);
      }
    };
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await page.getByRole('button', { name: 'Edit PDF', exact: true }).first().click();
  const line = page.locator('.oo-pdf-textbox[data-source-text^="Beratung"]').first();
  await expect(line).toBeVisible({ timeout: 30_000 });
  await line.dblclick();
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 15_000 });
  await page.keyboard.press('End');
  await page.keyboard.type('Ü');
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => page.evaluate(() => (window as any).__asked || 0), { timeout: 30_000,
    message: 'what belongs to the line is asked for with the other font' }).toBeGreaterThan(0);
  expect(held, 'the shaper is held back until then').toBeGreaterThan(0);
  release();
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  const saved = testInfo.outputPath('saved.pdf');
  await (await download).saveAs(saved);
  expect(execFileSync('pdftotext', ['-l', '1', saved, '-'], { encoding: 'utf8' }).replace(/\s/gu, '')).toContain('BadÜ');
  await expect(page.getByRole('alert')).toHaveCount(0);
});
