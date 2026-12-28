import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { openPdfTools, selectAllObjects, uploadPdf } from './util';
import { settle, surfaceOf } from './support/text-over-shape';

// redo-of-a-text-edit-does-nothing (2026-12-22): change a line, Undo, then Redo or change the same line again. In a font
// the file does not embed the second step was lost ("Command target could not be rebound"). The core's cases, with
// shapes and page commands: test/unit/pdf-editor/undo-then-edit-again-worker.test.mjs.

const N = PDFName.of;
async function fixture(info: TestInfo) {
  const pdf = await PDFDocument.create();
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([400, 300]);
  const face = (name: string, stem: number, wide: number) => pdf.context.register(pdf.context.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: name,
    Encoding: 'WinAnsiEncoding', FirstChar: 32, LastChar: 126,
    Widths: Array.from({ length: 95 }, (_, index) => Math.round(helvetica.widthOfTextAtSize(String.fromCharCode(32 + index), 1000) * wide)),
    FontDescriptor: pdf.context.register(pdf.context.obj({ Type: 'FontDescriptor', FontName: name, Flags: 34, FontBBox: [-200, -250, 1200, 950],
      ItalicAngle: 0, Ascent: 900, Descent: -210, CapHeight: 720, StemV: stem })) }));
  page.node.set(N('Resources'), pdf.context.obj({ Font: { F1: face('CenturySchoolbook,Bold', 140, 1.12), F2: face('Narrowface', 40, 0.6) } }));
  page.node.set(N('Contents'), pdf.context.register(pdf.context.stream(
    'BT /F1 18 Tf 40 240 Td (UNITED STATES COURT) Tj ET BT /F2 14 Tf 40 180 Td (Another line in another face) Tj ET 0.2 0.4 0.8 rg 60 40 100 60 re f')));
  const file = info.outputPath('substitute-font.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  return file;
}

const heading = (page: Page) => page.locator('.oo-pdf-textbox').evaluateAll(boxes => boxes.map(box => (box as HTMLElement).dataset.currentText || '')
  .find(text => /STATES|XXX/.test(text)) || '');
const at = async (page: Page, x: number, y: number) => {
  const box = (await surfaceOf(page).boundingBox())!;
  return [box.x + box.width * x / 400, box.y + box.height * (300 - y) / 300] as const;
};
async function type(page: Page, text: string) {
  await page.mouse.dblclick(...await at(page, 90, 246));
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(text, { delay: 30 });
  await page.mouse.click(...await at(page, 380, 120));
  await settle(page);
}

test.beforeEach(async ({ page }, info) => {
  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); });
  await openPdfTools(page, 'document');
  await uploadPdf(page, await fixture(info));
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 60_000 }).toBe('open');
  await selectAllObjects(page);
  await settle(page);
  await type(page, 'XXX FIRST');
  await expect.poll(() => heading(page)).toBe('XXX FIRST');
  await page.keyboard.press('ControlOrMeta+z');
  await settle(page);
  await expect.poll(() => heading(page)).toBe('UNITED STATES COURT');
});

test('Redo after Undo brings a changed line back', async ({ page }) => {
  for (let round = 0; round < 2; round += 1) {
    await page.keyboard.press('ControlOrMeta+y');
    await settle(page);
    await expect.poll(() => heading(page)).toBe('XXX FIRST');
    await page.keyboard.press('ControlOrMeta+z');
    await settle(page);
    await expect.poll(() => heading(page)).toBe('UNITED STATES COURT');
  }
  await expect(page.locator('.oo-pdf-history-blocked')).toHaveCount(0);
});

test('the same line can be changed again after Undo', async ({ page }) => {
  await type(page, 'XXX SECOND');
  await expect.poll(() => heading(page)).toBe('XXX SECOND');
  await expect(page.locator('.toast')).toHaveCount(0);
});
