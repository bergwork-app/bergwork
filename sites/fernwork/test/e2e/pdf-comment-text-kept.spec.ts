// F23 (mobile round 2, interne Notiz comment-text-lost-on-minimize): the text typed into a comment stayed in the
// session but was missing from the saved PDF (/Contents ()) and from the restored draft. On a phone the keyboard is
// closed with the Back key, the textarea keeps the focus, and "Minimize comment" removes it without a blur: the text
// was only in the uncommitted draft. Shipped defaults, a one-page pdf-lib file.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString, PDFHexString, StandardFonts } from 'pdf-lib';
import { shippedDefaults } from './support/editor';
import { openEveryday, settle } from './support/everyday';
import { clickAndDownload, selectPdfTool } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(120_000);

const SIZE = { width: 595.28, height: 841.89 };
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function onePage(file: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([SIZE.width, SIZE.height]);
  page.drawText('Kommentar-Test', { x: 60, y: 760, size: 18, font });
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
}

async function commentContents(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const out: string[] = [];
  for (const pdfPage of pdf.getPages()) {
    const value = pdfPage.node.get(PDFName.of('Annots'));
    const annots = value ? pdf.context.lookup(value) : null;
    if (!(annots instanceof PDFArray)) continue;
    for (let index = 0; index < annots.size(); index += 1) {
      const annot = annots.lookup(index, PDFDict);
      if (String(annot.get(PDFName.of('Subtype'))) !== '/Text') continue;
      const contents = annot.lookup(PDFName.of('Contents'));
      out.push(contents instanceof PDFString || contents instanceof PDFHexString ? contents.decodeText() : '');
    }
  }
  return out;
}

async function placeComment(page: Page, text: string) {
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  const before = await revision(page);
  await selectPdfTool(page, 'Comment');
  await page.mouse.click(sheet.x + sheet.width * 0.6, sheet.y + sheet.height * 0.3);
  const textarea = page.locator('.oo-pdf-comment-popover textarea').first();
  await expect(textarea).toBeFocused({ timeout: 10_000 });
  await page.keyboard.type(text);
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  return textarea;
}

test('a comment minimized while its text field still has the focus keeps the text in the saved PDF', async ({ page }, info) => {
  const file = info.outputPath('one-page.pdf');
  await onePage(file);
  await openEveryday(page, file);
  const textarea = await placeComment(page, 'Bitte pruefen');
  // The phone way: the keyboard is gone (Back key), the field is still focused, then Minimize.
  await expect(textarea).toBeFocused();
  await page.getByRole('button', { name: 'Minimize comment' }).last().click();
  await expect(page.locator('.oo-pdf-comment-popover')).toHaveCount(0);
  await settle(page);
  const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'comment-minimized');
  expect(await commentContents(new Uint8Array(saved.bytes))).toEqual(['Bitte pruefen']);
});

test('a comment closed with Escape from its text field keeps the text in the saved PDF', async ({ page }, info) => {
  const file = info.outputPath('one-page.pdf');
  await onePage(file);
  await openEveryday(page, file);
  await placeComment(page, 'Mit Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('.oo-pdf-comment-popover')).toHaveCount(0);
  await settle(page);
  const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'comment-escape');
  expect(await commentContents(new Uint8Array(saved.bytes))).toEqual(['Mit Escape']);
});

test('a comment left by choosing another tool keeps the text in the saved PDF', async ({ page }, info) => {
  const file = info.outputPath('one-page.pdf');
  await onePage(file);
  await openEveryday(page, file);
  await placeComment(page, 'Zweiter Weg');
  await selectPdfTool(page, 'Pan');
  await settle(page);
  const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'comment-pan');
  expect(await commentContents(new Uint8Array(saved.bytes))).toEqual(['Zweiter Weg']);
});

test('Save leaves a note open and backs up the next words without changing the saved copy', async ({ page }, info) => {
  const file = info.outputPath('note.pdf');
  await onePage(file);
  await openEveryday(page, file);
  const area = await placeComment(page, 'Check this');
  await area.evaluate(node => (node as HTMLTextAreaElement).setSelectionRange(6, 10));
  const saved = await clickAndDownload(page, () => page.keyboard.press('Control+s'), 'note');
  expect(await commentContents(saved.bytes)).toEqual(['Check this']);
  await expect(area).toBeFocused();
  await page.keyboard.type('again');
  await expect(area).toHaveValue('Check again');
  await area.press('Control+z');
  await expect(area).toHaveValue('Check this');
  await area.press('Control+y');
  await expect(area).toHaveValue('Check again');
  const before = await revision(page);
  await expect.poll(() => revision(page)).toBeGreaterThan(before);
  await expect(area).toBeFocused();
  await expect(page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes')).toBeAttached();
  const next = await clickAndDownload(page, () => page.keyboard.press('Control+s'), 'continued-note');
  expect(await commentContents(next.bytes)).toEqual(['Check again']);
});
