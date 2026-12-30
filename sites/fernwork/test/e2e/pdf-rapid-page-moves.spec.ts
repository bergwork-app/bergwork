import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { gateNextCommit } from './support/everyday';
import { clickAndDownload, openPdfTools, openPagesPanel, uploadPdf } from './util';

async function open(page: Page, info: TestInfo, count = 8, height = 400) {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < count; ++i) pdf.addPage([300, height + i]).drawText(`Section ${i + 1}`);
  // Page 2 links to page 1. Its bookmark and a note on page 1 must follow
  // that same page even when it moves several times before the first write.
  const [first, second] = pdf.getPages();
  const destination = [first.ref, 'Fit'];
  second.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [10, 30, 80, 50], Dest: destination,
  })));
  first.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [20, 40, 40, 60], Contents: PDFString.of('First note'),
  })));
  const outlines = pdf.context.obj({ Type: 'Outlines', Count: 1 });
  const root = pdf.context.register(outlines);
  const mark = pdf.context.register(pdf.context.obj({ Parent: root, Title: PDFString.of('First section'), Dest: destination }));
  outlines.set(PDFName.of('First'), mark);
  outlines.set(PDFName.of('Last'), mark);
  pdf.catalog.set(PDFName.of('Outlines'), root);
  const path = info.outputPath('sections.pdf');
  writeFileSync(path, await pdf.save());
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await openPagesPanel(page);
}
const thumb = (page: Page, index: number) => page.locator(`.oo-pdf-thumb[data-page-index="${index}"]`);
const order = (page: Page) => page.locator('.oo-pdf-sheet').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-page-id')));

test('successive page moves show before the first write and save in that order', async ({ page }, info) => {
  await open(page, info);
  const original = await order(page);
  const gate = await gateNextCommit(page);
  const down = page.getByRole('button', { name: 'Move down', exact: true });
  const canvas = thumb(page, 0).locator('canvas');
  await expect(canvas).toHaveAttribute('data-render-engine', 'pdfium-session');
  await canvas.evaluate(node => {
    node.setAttribute('data-initial-canvas', 'true');
    new MutationObserver(() => node.setAttribute('data-repainted', 'true'))
      .observe(node, { attributes: true, attributeFilter: ['width', 'height'] });
  });
  try {
    await down.click();
    await expect.poll(gate.held).toBe(1);
    await down.click();
    await expect(thumb(page, 2)).toHaveAttribute('data-page-id', original[0]!);
    await down.click();
    await expect(thumb(page, 3)).toHaveAttribute('data-page-id', original[0]!);
    const saved = await clickAndDownload(page, async () => {
      await page.keyboard.press('Control+s');
      await gate.open();
    }, 'rapid-moves');
    const pdf = await PDFDocument.load(saved.bytes);
    expect(pdf.getPages().map(item => item.getHeight())).toEqual([401, 402, 403, 400, 404, 405, 406, 407]);
    const pages = pdf.getPages();
    const annotation = (index: number) => pages[index].node.Annots()!.lookup(0, PDFDict);
    const destination = (dict: PDFDict) => dict.lookup(PDFName.of('Dest'), PDFArray).get(0);
    const mark = pdf.catalog.lookup(PDFName.of('Outlines'), PDFDict).lookup(PDFName.of('First'), PDFDict);
    expect(destination(mark)).toEqual(pages[3].ref);
    expect(destination(annotation(0))).toEqual(pages[3].ref);
    expect(annotation(3).lookup(PDFName.of('Contents'), PDFString).decodeText()).toBe('First note');
  } finally {
    await gate.open();
  }
  await expect.poll(() => order(page)).toEqual([1, 2, 3, 0, 4, 5, 6, 7].map(i => original[i]));
  await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('aria-busy', 'false');
  await expect(thumb(page, 3).locator('canvas')).toHaveAttribute('data-initial-canvas', 'true');
  await expect(thumb(page, 3).locator('canvas')).not.toHaveAttribute('data-repainted', 'true');
  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await expect.poll(() => order(page)).toEqual([1, 2, 3, 0, 4, 5, 6, 7].map(i => original[i]));
  await page.keyboard.press('Control+z');
  await expect.poll(() => order(page)).toEqual([1, 2, 0, 3, 4, 5, 6, 7].map(i => original[i]));
});

test('a refused move rolls back the preview and cancels moves based on it', async ({ page }, info) => {
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    (window as any).submittedMoves = 0;
    Worker.prototype.postMessage = function(message: any, transfer: any = []) {
      if (message?.type === 'applyTransaction' && message.payload.commands[0].type === 'page.move' &&
          ++(window as any).submittedMoves === 2) {
        message = structuredClone(message);
        message.payload.commands[0].payload.destinationIndex = -1;
      }
      post.call(this, message, transfer);
    };
  });
  await open(page, info);
  const original = await order(page);
  const gate = await gateNextCommit(page);
  const down = page.getByRole('button', { name: 'Move down', exact: true });
  try {
    await down.click();
    await expect.poll(gate.held).toBe(1);
    await down.click();
    await expect(thumb(page, 2)).toHaveAttribute('data-page-id', original[0]!);
    await down.click();
    await expect(thumb(page, 3)).toHaveAttribute('data-page-id', original[0]!);
    const saved = await clickAndDownload(page, async () => {
      await page.keyboard.press('Control+s');
      await gate.open();
    }, 'refused-move');
    const pdf = await PDFDocument.load(saved.bytes);
    expect(pdf.getPages().map(item => item.getHeight())).toEqual([401, 400, 402, 403, 404, 405, 406, 407]);
  } finally {
    await gate.open();
  }
  await expect(page.locator('.toast-error').first()).toBeVisible();
  expect(await page.evaluate(() => (window as any).submittedMoves)).toBe(2);
  await expect.poll(() => order(page)).toEqual([1, 0, 2, 3, 4, 5, 6, 7].map(i => original[i]));
  await expect(thumb(page, 1)).toHaveAttribute('data-page-id', original[0]!);
  await expect(thumb(page, 1)).toHaveClass(/is-active/);
  await page.keyboard.press('Control+z');
  await expect.poll(() => order(page)).toEqual(original);
});

test('a pending move guards close and a queued deletion uses the new page numbers', async ({ page }, info) => {
  await open(page, info);
  const original = await order(page);
  const gate = await gateNextCommit(page);
  const down = page.getByRole('button', { name: 'Move down', exact: true });
  try {
    await expect.poll(() => page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
    // Ask to close on the same turn, before the first transaction starts.
    expect(await down.evaluate(button => {
      (button as HTMLButtonElement).click();
      return window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    })).toBe(false);
    await expect.poll(gate.held).toBe(1);
    await down.click();
    await expect(thumb(page, 1)).toHaveAttribute('data-page-id', original[2]!);
    await thumb(page, 1).click();
    await page.getByRole('button', { name: 'Delete page', exact: true }).click();
  } finally {
    await gate.open();
  }
  await expect(page.locator('.toast').filter({ hasText: 'Page 2 deleted.' })).toBeVisible();
  await expect.poll(() => order(page)).toEqual([1, 0, 3, 4, 5, 6, 7].map(i => original[i]));
  await expect(thumb(page, 0)).toHaveClass(/is-active/);
});

test('sorting dense pages keeps the active editor without loading distant sheets', async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('oo-pdf-dense-overlay', 'always'));
  await open(page, info, 12, 1800);
  const original = await order(page);
  const sheet = (index: number) => page.locator(`.oo-pdf-sheet[data-page-index="${index}"]`);
  const down = page.getByRole('button', { name: 'Move down', exact: true });
  for (let i = 1; i <= 4; i++) {
    await down.click();
    await expect(thumb(page, i)).toHaveAttribute('data-page-id', original[0]!);
  }
  await expect(sheet(4)).toHaveAttribute('data-page-id', original[0]!);
  await expect(sheet(4).locator('.oo-pdf-page-surface')).toBeInViewport();
  await expect(sheet(7)).toHaveClass(/oo-pdf-sheet-placeholder/);
  await expect(thumb(page, 7)).toBeAttached();
  await thumb(page, 7).click();
  await expect(sheet(7).locator('.oo-pdf-page-surface')).toBeInViewport();
});

test('scrolling away from a focused field while sorting dense pages keeps the draft for save', async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('oo-pdf-dense-overlay', 'always'));
  const pdf = await PDFDocument.create();
  for (let i = 0; i < 12; i++) pdf.addPage([500, 900]);
  pdf.getForm().createTextField('entry').addToPage(pdf.getPages()[0], { x: 40, y: 780, width: 300, height: 24 });
  const path = info.outputPath('entry.pdf');
  writeFileSync(path, await pdf.save());
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await openPagesPanel(page);
  const field = page.locator('.oo-pdf-form-layer input[data-field-name="entry"]');
  await field.fill('Keep this draft');
  await page.locator('.oo-pdf-sheet').last().evaluate(sheet => sheet.scrollIntoView({ block: 'center' }));
  await expect(page.locator('.oo-pdf-sheet').last().locator('.oo-pdf-page-surface')).toBeInViewport();
  await expect(field).toBeFocused();
  const saved = await clickAndDownload(page, () => page.keyboard.press('Control+s'), 'entry');
  expect((await PDFDocument.load(saved.bytes)).getForm().getTextField('entry').getText()).toBe('Keep this draft');
});
