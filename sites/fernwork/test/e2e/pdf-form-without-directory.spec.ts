import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { clickAndDownload, openPdfTools, openToolbarPopover, selectAllObjects, uploadPdf } from './util';
import { settle, surfaceOf } from './support/text-over-shape';

// form-fields-without-acroform-look-empty (2026-12-22): a page taken out of a longer form keeps its filled-in fields, but the
// document has no /AcroForm. The editor showed them empty; poppler, MuPDF and others show the values.

const N = PDFName.of;
async function openLooseForm(page: Page, info: TestInfo) {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const sheet = pdf.addPage([400, 300]);
  const font = context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }));
  const appearance = context.register(context.stream('/Tx BMC q BT /F1 16 Tf 0 g 4 8 Td (Erika Beispiel) Tj ET Q EMC',
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 240, 28], Resources: { Font: { F1: font } } }));
  sheet.node.set(N('Annots'), context.obj([context.register(context.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', F: 4,
    T: PDFString.of('Name'), V: PDFString.of('Erika Beispiel'), DA: PDFString.of('/F1 16 Tf 0 g'), Rect: [80, 200, 320, 228], AP: { N: appearance } }))]));
  sheet.node.set(N('Contents'), context.register(context.stream('0.2 0.4 0.8 rg 60 40 100 60 re f')));
  const file = info.outputPath('form.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));

  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); localStorage.setItem('oo-pdf-snap', 'off'); });
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 60_000 }).toBe('open');
}

async function save(page: Page) {
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'form');
  return { bytes, pdf: await PDFDocument.load(bytes) };
}

test('a filled form without a form directory shows its values, and keeps one typed into it', async ({ page }, info) => {
  await openLooseForm(page, info);
  // Dark pixels of the page picture inside the field.
  const ink = async () => {
    await settle(page);
    return surfaceOf(page).locator('canvas.oo-pdf-page-canvas').first().evaluate((node: HTMLCanvasElement) => {
      const copy = new OffscreenCanvas(400, 300);
      const context2d = copy.getContext('2d')!;
      context2d.drawImage(node, 0, 0, 400, 300);
      const { data } = context2d.getImageData(82, 74, 236, 24);
      let dark = 0;
      for (let at = 0; at < data.length; at += 4) if (data[at + 3] > 128 && data[at] + data[at + 1] + data[at + 2] < 380) dark += 1;
      return dark;
    });
  };
  const opened = await ink();
  expect(opened, 'the value on opening').toBeGreaterThan(100);

  await selectAllObjects(page);
  const box = (await surfaceOf(page).boundingBox())!;
  await page.mouse.click(box.x + box.width * 110 / 400, box.y + box.height * 230 / 300);
  await page.keyboard.press('Delete');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  expect(await ink(), 'the value after an edit').toBeGreaterThan(opened * 0.9);
  const { pdf: saved } = await save(page);
  expect(saved.catalog.get(N('AcroForm')), 'no form directory added').toBeUndefined();
  expect(String((saved.getPage(0).node.Annots()!.lookup(0) as any).lookup(N('V')))).toContain('Erika Beispiel');

  // Typing in the field: the value is saved, now with a directory, which it needs.
  await page.keyboard.press('Escape');
  const field = page.getByRole('textbox', { name: 'Name', exact: true });
  await field.click();
  await field.fill('Max Muster');
  await field.blur();
  await settle(page);
  const filled = await save(page);
  expect(filled.pdf.getForm().getTextField('Name').getText()).toBe('Max Muster');
  writeFileSync(info.outputPath('filled.pdf'), filled.bytes);
  expect(execFileSync('pdftotext', [info.outputPath('filled.pdf'), '-']).toString()).toContain('Max Muster');
});

// loose-form-fields-after-a-text-box (2026-12-22): a text box makes PDFium write a directory without fields.
test('a text box changes nothing about filling in such a form', async ({ page }, info) => {
  await openLooseForm(page, info);
  const box = (await surfaceOf(page).boundingBox())!;
  const at = (x: number, y: number) => [box.x + box.width * x / 400, box.y + box.height * y / 300] as const;
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  const markup = await openToolbarPopover(page, 'Markup');
  await markup.getByRole('button', { name: 'Text box', exact: true }).click();
  await page.mouse.click(...at(220, 150));
  await page.waitForTimeout(400);
  await page.keyboard.type('Notiz', { delay: 10 });
  await page.keyboard.press('Control+Enter');
  await expect(undo).toBeEnabled({ timeout: 30_000 });
  await settle(page);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  // The field as it is on screen, without the pointer.
  const look = async (step: string) => {
    await page.mouse.move(8, 500);
    await settle(page);
    const [x, y] = at(76, 68);
    return page.screenshot({ clip: { x, y, width: box.width * 248 / 400, height: box.height * 36 / 300 }, caret: 'hide', path: info.outputPath(`${step}.png`) });
  };
  const before = await look('before');
  const field = page.getByRole('textbox', { name: 'Name', exact: true });
  await field.click();
  await field.fill('Max Muster');
  await field.blur();
  await expect.poll(async () => (await look('typed')).equals(before), { timeout: 15_000 }).toBe(false);
  const filled = await save(page);
  expect(filled.pdf.getForm().getTextField('Name').getText()).toBe('Max Muster');
  writeFileSync(info.outputPath('filled.pdf'), filled.bytes);
  const text = execFileSync('pdftotext', [info.outputPath('filled.pdf'), '-']).toString();
  expect(text).toContain('Max Muster');
  expect(text).toContain('Notiz');
  await undo.click();
  await expect(field).toHaveValue('Erika Beispiel');
  await expect.poll(async () => (await look('undone')).equals(before), { timeout: 15_000, message: 'Undo brings the picture back' }).toBe(true);
});
