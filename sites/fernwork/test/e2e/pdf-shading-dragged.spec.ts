// A colour gradient of the file (shading) dragged with the mouse: it goes along, the file stays open, is saved with it and
// Undo puts it back. One drag locked the file until 2026-12-25 ("PDFium matrix update failed"; random runs, sample_form.pdf).
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, openPdfTools, selectPdfTool, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1200, height: 900 } });

test('a colour gradient is dragged, saved, put back by Undo and nudged with the arrow keys', async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }));
  const pdf = await PDFDocument.create(), sheet = pdf.addPage([600, 400]), ctx = pdf.context;
  sheet.drawText('Name', { x: 60, y: 340, size: 14, font: await pdf.embedFont(StandardFonts.Helvetica) });
  const fn = ctx.register(ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: [1, 0.3, 0], C1: [1, 0.8, 0.4], N: 1 }));
  const shading = ctx.register(ctx.obj({ ShadingType: 2, ColorSpace: 'DeviceRGB', Coords: [60, 0, 260, 0], Function: fn, Extend: [true, true] }));
  sheet.node.Resources()!.set(PDFName.of('Shading'), ctx.obj({ Sh0: shading }));
  sheet.node.addContentStream(ctx.register(ctx.flateStream('q 60 260 200 40 re W n /Sh0 sh Q')));
  const file = info.outputPath('gradient.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectPdfTool(page, 'Select');
  const gradient = page.locator('.oo-pdf-native-object.type-shading');
  await expect(gradient).toHaveCount(1);
  const settled = async (p: Page) => { await waitIdle(p, 30_000); await p.waitForTimeout(400); };
  /** Where Poppler shows the gradient in the saved file: its box in page points from the top left. */
  const saved = async (name: string) => {
    const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
    const target = info.outputPath(`${name}.pdf`);
    writeFileSync(target, bytes);
    const png = decodePng(execFileSync('pdftoppm', ['-r', '72', '-png', target], { maxBuffer: 1 << 26 }));
    const xs: number[] = [], ys: number[] = [];
    for (let y = 0; y < png.height; y += 1) for (let x = 0; x < png.width; x += 1) {
      const at = (y * png.width + x) * 4;
      if (png.rgba[at] - png.rgba[at + 2] > 80) { xs.push(x); ys.push(y); }
    }
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs) + 1, Math.max(...ys) + 1];
  };
  const near = (box: number[], wanted: number[]) => expect(box.every((value, side) => Math.abs(value - wanted[side]) <= 2), `${box} is ${wanted}`).toBe(true);
  const scale = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!.width / 600;
  const box = (await gradient.boundingBox())!;
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 120 * scale, from.y + 90 * scale, { steps: 12 });
  await page.mouse.up();
  await settled(page);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  near(await saved('dragged'), [180, 190, 380, 230]);

  await page.keyboard.press('Control+z');
  await settled(page);
  near(await saved('undone'), [60, 100, 260, 140]);
  await page.keyboard.press('Control+y');
  await settled(page);
  near(await saved('redone'), [180, 190, 380, 230]);

  const again = (await gradient.boundingBox())!;
  await page.mouse.click(again.x + again.width / 2, again.y + again.height / 2);
  for (let i = 0; i < 5; i += 1) await page.keyboard.press('ArrowLeft');
  await settled(page);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  expect((await saved('nudged'))[0]).toBeLessThan(180);
});
