// interne Notiz redo-comment-after-page-delete-taints-session: delete a page, add a comment and a FreeText (a
// callout), undo everything, redo everything. The Redo of the comment tried to put the annotation object of the
// document the page-delete Undo had replaced back onto the page ("PDFium could not reattach annotation …"), the engine
// then refused every later step ("A PDF mutation failed after native state changed"), Save PDF included. Shipped
// defaults, a small three-page pdf-lib file.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { recordToasts, shippedDefaults } from './support/editor';
import { TAG, openEveryday, settle } from './support/everyday';
import { clickAndDownload, closeToolsDrawer, openPagesPanel, openToolbarPopover, selectPdfTool } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(180_000);

const SIZE = { width: 595.28, height: 841.89 };
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const lastError = (page: Page) => page.evaluate(() => String((window as any).__fernworkLastLivePdfError || ''));
const history = (page: Page) => page.evaluate(() => (window as any).__fernworkDebugLog?.snapshot?.()?.pdf?.history || {});

async function threePages(file: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const name of ['Erste Seite', 'Zweite Seite', 'Dritte Seite']) {
    const page = pdf.addPage([SIZE.width, SIZE.height]);
    page.drawText('Kopfzeile', { x: 60, y: 800, size: 9, font });
    page.drawText(name, { x: 60, y: 700, size: 18, font });
  }
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
}

async function screenPoint(page: Page, point: { x: number; y: number }) {
  const box = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  const zoom = box.width / SIZE.width;
  return { x: box.x + point.x * zoom, y: box.y + (SIZE.height - point.y) * zoom };
}

async function clickAt(page: Page, point: { x: number; y: number }) {
  const at = await screenPoint(page, point);
  await page.keyboard.down('Control'); // no snapping
  await page.mouse.click(at.x, at.y);
  await page.keyboard.up('Control');
}

async function quiet(page: Page, what: string) {
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await expect(page.getByText(/Applying (change|\d+ changes)/u)).toHaveCount(0, { timeout: 60_000 });
  await settle(page);
  expect(await lastError(page), `${what}: no live edit error`).toBe('');
}

async function annotationSubtypes(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  return pdf.getPages().map(pdfPage => {
    const value = pdfPage.node.get(PDFName.of('Annots'));
    const annots = value ? pdf.context.lookup(value) : null;
    if (!(annots instanceof PDFArray)) return [];
    return Array.from({ length: annots.size() }, (_, index) =>
      String(annots.lookup(index, PDFDict).get(PDFName.of('Subtype')))).sort();
  });
}

test('Redo All after a page delete, a comment and a FreeText restores all three; the PDF still saves', { tag: TAG }, async ({ page }, info) => {
  const file = info.outputPath('three-pages.pdf');
  await threePages(file);
  const toasts = await recordToasts(page);
  await openEveryday(page, file);
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3, { timeout: 30_000 });

  // Delete the second page.
  let before = await revision(page);
  await openPagesPanel(page);
  await page.locator('.oo-pdf-thumb').nth(1).click();
  await page.getByRole('button', { name: 'Delete page', exact: true }).click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2, { timeout: 30_000 });
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await closeToolsDrawer(page);
  await quiet(page, 'page delete');

  // A comment on the first page.
  before = await revision(page);
  await selectPdfTool(page, 'Comment');
  await clickAt(page, { x: 400, y: 600 });
  const textarea = page.locator('.oo-pdf-comment-popover textarea').first();
  await expect(textarea).toBeVisible({ timeout: 5_000 });
  await textarea.fill('Bitte prüfen');
  await textarea.blur();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await page.keyboard.press('Escape');
  await quiet(page, 'comment');

  // A FreeText: a callout (Text box in its Callout style).
  before = await revision(page);
  const markup = await openToolbarPopover(page, 'Markup');
  await markup.getByRole('button', { name: 'Text box', exact: true }).click();
  await page.getByRole('radiogroup', { name: 'Text box style' }).getByRole('radio', { name: 'Callout' }).click();
  await clickAt(page, { x: 150, y: 400 });
  await clickAt(page, { x: 250, y: 450 });
  const dialog = page.getByRole('dialog', { name: 'Callout text' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Callout text' }).fill('Abstand prüfen');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await page.keyboard.press('Escape');
  await quiet(page, 'callout');
  const steps = Number((await history(page)).past || 0);
  expect(steps, 'page delete, comment and callout are on the Undo list').toBeGreaterThanOrEqual(3);

  // Undo All.
  const undo = page.locator('button.oo-pdf-chrome-button[aria-label="Undo"]'); // the toolbar's, not a notice's
  for (let index = 0; index < steps; index += 1) {
    await expect(undo, `Undo ${index + 1} of ${steps}`).toBeEnabled({ timeout: 30_000 });
    await undo.click();
    await expect.poll(async () => Number((await history(page)).past), { timeout: 30_000 }).toBe(steps - index - 1);
    await quiet(page, `Undo ${index + 1}`);
  }
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3, { timeout: 30_000 });

  // Redo All.
  const redo = page.locator('button.oo-pdf-chrome-button[aria-label="Redo"]'); // the toolbar's, not a notice's
  for (let index = 0; index < steps; index += 1) {
    await expect(redo, `Redo ${index + 1} of ${steps}`).toBeEnabled({ timeout: 30_000 });
    await redo.click();
    await expect.poll(async () => Number((await history(page)).future), { timeout: 30_000 }).toBe(steps - index - 1);
    await quiet(page, `Redo ${index + 1}`);
  }
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2, { timeout: 30_000 });
  expect(toasts.toasts.map(toast => toast.text).filter(text => /could not|couldn't|failed|reopen/i.test(text)), 'no error notice')
    .toEqual([]);

  // The file has two pages, the comment and the callout on the first; saving is not refused.
  const download = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'redo-all');
  const subtypes = await annotationSubtypes(new Uint8Array(download.bytes));
  expect(subtypes.length).toBe(2);
  expect(subtypes[0]).toEqual(expect.arrayContaining(['/FreeText', '/Text']));
});
