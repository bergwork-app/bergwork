import { expect, Page, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { clickAndDownload, openPdfTools, openToolbarPopover, parsePdf, uploadPdf, selectAllObjects, selectPdfTool } from './util';

const LINES = [
  'Reading a page means selecting its words,',
  'copying a sentence out of the document',
  'and marking the passage that matters.',
];

async function makeFixture(path: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  LINES.forEach((line, index) => page.drawText(line, { x: 72, y: 740 - index * 22, size: 14, font }));
  writeFileSync(path, await pdf.save());
}

async function openFixture(page: Page, path: string) {
  await page.addInitScript(() => {
    try {
      localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
      sessionStorage.clear();
      // The cookie notice would lie over the lower part of the page.
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
    } catch {}
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  // Pan (reading) is the default tool; its text layer appears once the page is indexed.
  await expect(page.locator('.oo-pdf-reading-text')).toHaveCount(LINES.length, { timeout: 30_000 });
}

async function lineBox(page: Page, index: number) {
  const box = await page.locator('.oo-pdf-reading-text').nth(index).boundingBox();
  if (!box) throw new Error(`Reading line ${index} has no box.`);
  return box;
}

/** Drag from inside the first line to inside the last one, like a reader would. */
async function dragAcross(page: Page, from: number, to: number, startFraction = 0.25, endFraction = 0.6) {
  const start = await lineBox(page, from);
  const end = await lineBox(page, to);
  await page.mouse.move(start.x + start.width * startFraction, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width * endFraction, end.y + end.height / 2, { steps: 12 });
  await page.mouse.up();
}

function pageAnnotations(doc: Awaited<ReturnType<typeof parsePdf>>) {
  const annots = doc.context.lookup(doc.getPages()[0].node.get(PDFName.of('Annots')));
  if (!(annots instanceof PDFArray)) return [];
  return Array.from({ length: annots.size() }, (_, index) => doc.context.lookup(annots.get(index)) as PDFDict)
    .map(annotation => ({
      subtype: String(annotation.get(PDFName.of('Subtype'))),
      quads: (annotation.lookup(PDFName.of('QuadPoints')) as PDFArray | undefined)?.size() ?? 0,
      hasAppearance: annotation.has(PDFName.of('AP')),
    }));
}

test('dragging over text selects it, the selection is copyable and scrolling still pans from empty paper', async ({ page, context }, testInfo) => {
  const fixture = testInfo.outputPath('reading.pdf');
  await makeFixture(fixture);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openFixture(page, fixture);

  await dragAcross(page, 0, 1, 0, 1);
  const selected = await page.evaluate(() => String(window.getSelection()));
  // Lines are separate boxes on the page; the copy still has the line break.
  expect(selected.trim()).toBe(`${LINES[0]}\n${LINES[1]}`);

  const menu = page.getByRole('toolbar', { name: 'Selected text' });
  await expect(menu).toBeVisible();
  await menu.getByRole('button', { name: 'Copy' }).click();
  await expect(menu).toBeHidden();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied.replace(/\r\n/gu, '\n').trim()).toBe(`${LINES[0]}\n${LINES[1]}`);

  // A drag that starts on empty paper is still a pan, not a selection.
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  const viewport = page.locator('.oo-pdf-viewport');
  const before = await viewport.evaluate(node => node.scrollTop);
  const last = await lineBox(page, 2);
  await page.mouse.move(last.x + 40, last.y + 260);
  await page.mouse.down();
  await page.mouse.move(last.x + 40, last.y + 140, { steps: 6 });
  await page.mouse.up();
  expect(await page.evaluate(() => String(window.getSelection()))).toBe('');
  expect(await viewport.evaluate(node => node.scrollTop)).toBeGreaterThan(before);
});

test('highlight, underline and strikethrough follow the text lines and are real PDF text markup', { tag: '@critical' }, async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const fixture = testInfo.outputPath('reading.pdf');
  await makeFixture(fixture);
  await openFixture(page, fixture);
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  const markups = page.locator('.oo-pdf-text-markup');

  // From the reading selection: underline two lines.
  await dragAcross(page, 0, 1);
  await page.getByRole('toolbar', { name: 'Selected text' }).getByRole('button', { name: 'Underline' }).click();
  await expect(markups).toHaveCount(1);
  await expect(markups.first().locator('line')).toHaveCount(2);
  expect(await page.evaluate(() => String(window.getSelection()))).toBe('');

  // With the Highlight tool a drag over text marks it at once and the tool stays.
  await selectPdfTool(page, 'Highlight');
  await expect(page.locator('.oo-pdf-reading-layer.is-highlight')).toBeVisible();
  await dragAcross(page, 1, 2);
  await expect(markups).toHaveCount(2);
  await expect(markups.nth(1).locator('rect')).toHaveCount(2);
  const markupMenu = await openToolbarPopover(page, 'Markup');
  await expect(markupMenu.getByRole('button', { name: 'Highlight', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.locator('.oo-pdf-tool-group-markup > .oo-pdf-chrome-button').click();
  await expect(markupMenu).toBeHidden();
  await expect(page.locator('.oo-pdf-reading-layer.is-highlight')).toBeVisible();

  await selectPdfTool(page, 'Strikethrough');
  await dragAcross(page, 2, 2, 0.1, 0.5);
  await expect(markups).toHaveCount(3);
  await expect(undo).toBeEnabled();

  const exported = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'text-markup');
  const annotations = pageAnnotations(await parsePdf(exported.bytes));
  expect(annotations.map(annotation => annotation.subtype).sort()).toEqual(['/Highlight', '/StrikeOut', '/Underline']);
  // Eight numbers per marked line.
  expect(annotations.find(annotation => annotation.subtype === '/Underline')?.quads).toBe(16);
  expect(annotations.find(annotation => annotation.subtype === '/Highlight')?.quads).toBe(16);
  expect(annotations.find(annotation => annotation.subtype === '/StrikeOut')?.quads).toBe(8);
  expect(annotations.every(annotation => annotation.hasAppearance)).toBe(true);

  // Undo removes the last markup only.
  await undo.click();
  await expect(markups).toHaveCount(2, { timeout: 30_000 });

  // The exported file opens again with its markup lines intact.
  await uploadPdf(page, exported.path);
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-text-markup')).toHaveCount(3, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-text-markup line')).toHaveCount(3);
  await expect(page.locator('.oo-pdf-text-markup rect')).toHaveCount(2);
});

test('print sends the current document to the print dialog', async ({ page }, testInfo) => {
  const fixture = testInfo.outputPath('reading.pdf');
  await makeFixture(fixture);
  await openFixture(page, fixture);
  await page.evaluate(() => {
    (window as any).__printCalls = [];
    const getter = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow')!.get!;
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
      configurable: true,
      get() {
        const target = getter.call(this);
        if (target) target.print = () => (window as any).__printCalls.push({ pdf: String(this.src).startsWith('blob:'), images: this.contentDocument?.images?.length ?? 0 });
        return target;
      },
    });
  });
  await page.keyboard.press('Control+p');
  await expect.poll(() => page.evaluate(() => (window as any).__printCalls.length), { timeout: 30_000 }).toBe(1);
  const call = await page.evaluate(() => (window as any).__printCalls[0]);
  // A browser with a PDF viewer prints the PDF itself, a bare web view page images.
  expect(call.pdf || call.images === 1).toBe(true);
});
