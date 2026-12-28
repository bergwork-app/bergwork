// A click on a text box that lies over a scan's invisible text means the box: Delete, a double-click and a drag take the box and leave
// the scan's text alone, however long the user waits between them (interne Notiz text-box-over-invisible-text).
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, TextRenderingMode, beginText, endText, setFontAndSize, setTextMatrix, setTextRenderingMode, showText } from 'pdf-lib';
import { shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, extractPdfText, openPdfTools, selectPdfTool, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1440, height: 900 } });
test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP48uUDAAW4Atn34RMmAAAAAElFTkSuQmCC';
const HIDDEN = 'scanned words';
const field = (page: Page) => page.evaluate(() => {
  const node = document.activeElement as HTMLTextAreaElement | null;
  return node?.tagName === 'TEXTAREA' ? node.value : null;
});

/** A scanned page: a picture over the whole sheet, its recognised text invisible; the user's own text box lies over one small line of it. */
async function scan(page: Page, file: string) {
  const doc = await PDFDocument.create(), sheetOf = doc.addPage([612, 700]), font = await doc.embedFont(StandardFonts.Helvetica);
  sheetOf.drawImage(await doc.embedPng(Buffer.from(PNG, 'base64')), { x: 0, y: 0, width: 612, height: 700 });
  const name = sheetOf.node.newFontDictionary(font.name, font.ref);
  for (const [text, y] of [[HIDDEN, 447], ['another scanned line', 200]] as const) sheetOf.pushOperators(beginText(), setTextRenderingMode(TextRenderingMode.Invisible),
    setFontAndSize(name, 6), setTextMatrix(1, 0, 0, 1, 160, y), showText(font.encodeText(text)), endText());
  writeFileSync(file, await doc.save());
  await openPdfTools(page, 'edit');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await waitIdle(page, 30_000);
  await selectPdfTool(page, 'Select');
  await expect(page.locator('.oo-pdf-textbox.is-invisible-text')).toHaveCount(2);
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  await selectPdfTool(page, 'Text');
  await page.mouse.click(sheet.x + 150 * sheet.width / 612, sheet.y + 250 * sheet.width / 612);
  await expect.poll(() => field(page), { timeout: 10_000 }).not.toBeNull();
  await page.keyboard.type('My own long note here');
  const away = async () => { await page.mouse.click(sheet.x + 480, sheet.y + 600); await expect.poll(() => field(page)).toBeNull(); await waitIdle(page, 30_000); };
  await away();
  await selectPdfTool(page, 'Select');
  // The place of the box that lies on the hidden line.
  const box = page.locator('.oo-pdf-object.type-text').first();
  const at = async () => {
    const own = (await box.boundingBox())!, lines = await page.locator('.oo-pdf-textbox.is-invisible-text').evaluateAll(nodes => nodes.map(node => { const r = node.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; }));
    const line = lines.find(one => one.l < own.x + own.width && one.r > own.x && one.t < own.y + own.height && one.b > own.y);
    expect(line, 'the box lies over a hidden line').toBeTruthy();
    return { x: (Math.max(line!.l, own.x) + Math.min(line!.r, own.x + own.width)) / 2, y: (Math.max(line!.t, own.y) + Math.min(line!.b, own.y + own.height)) / 2 };
  };
  // Read back without spaces: the letters of a text box are written one by one.
  const saved = async (name: string) => (await extractPdfText((await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name)).bytes)).replace(/\s+/gu, '');
  return { box, at, away, saved, sheet };
}

for (const pause of [100, 1_000, 3_000]) test(`Delete ${pause} ms after a click on a text box over a scan takes the box, not the scan's text`, async ({ page }, info) => {
  const { box, at, away, saved } = await scan(page, info.outputPath('scan.pdf'));
  const point = await at();
  await away();
  await page.waitForTimeout(pause);
  await page.mouse.click(point.x, point.y);
  await page.waitForTimeout(pause);
  await page.keyboard.press('Delete');
  await waitIdle(page, 30_000);
  await expect(box).toHaveCount(0);
  await expect(page.locator('.oo-pdf-textbox.is-invisible-text')).toHaveCount(2);
  const text = await saved('scan');
  expect(text).toContain('scannedwords');
  expect(text).toContain('anotherscannedline');
  expect(text).not.toContain('Myown');
});

test('a double-click on the box opens the box; the scan\'s text beside it is still one click away', async ({ page }, info) => {
  const { at, away, saved } = await scan(page, info.outputPath('scan.pdf'));
  const point = await at();
  await page.mouse.dblclick(point.x, point.y);
  await expect.poll(() => field(page), { timeout: 10_000 }).toBe('My own long note here');
  await away();
  const other = page.locator('.oo-pdf-textbox.is-invisible-text').last(), line = (await other.boundingBox())!;
  await page.mouse.click(line.x + line.width / 2, line.y + line.height / 2);
  await expect(page.locator('.oo-pdf-textbox.is-invisible-text.is-selected')).toHaveCount(1);
  await page.keyboard.press('Escape');
  const text = await saved('scan');
  expect(text).toContain('scannedwords');
  expect(text).toContain('Myownlongnotehere');
});
