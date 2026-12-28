// What a frame drawn with the mouse has selected, Delete removes: page text and pictures, alone and together with own objects, also after
// they were moved; one Undo brings all of it back (interne Notiz delete-after-marquee-refused).
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, extractPdfText, openPdfTools, selectPdfTool, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1440, height: 900 } });
test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
/** `frame` in page points from the top left; `gone`: what it takes. */
const CASES = [
  { name: 'one line of the page', frame: [80, 90, 420, 135], gone: ['line'] },
  { name: 'one line of the page, the frame drawn from right to left', frame: [420, 135, 80, 90], gone: ['line'] },
  { name: 'a line of the page and an own text box', frame: [80, 90, 420, 215], gone: ['line', 'box'] },
  { name: 'a picture of the page and an own shape', frame: [80, 290, 480, 420], gone: ['picture', 'shape'] },
  { name: 'all four, moved before', frame: [60, 80, 500, 430], gone: ['line', 'box', 'picture', 'shape'], move: true },
] as const;
const things = (page: Page) => page.evaluate(() => ({
  line: document.querySelectorAll('.oo-pdf-textbox[data-source-text="Page line one"]').length,
  far: document.querySelectorAll('.oo-pdf-textbox[data-source-text="Far below"]').length,
  picture: document.querySelectorAll('.oo-pdf-sheet .oo-pdf-imagebox').length,
  box: document.querySelectorAll('.oo-pdf-object.type-text').length,
  shape: document.querySelectorAll('.oo-pdf-object.type-rect').length,
}));

/** A page with a line, a second one far below and a picture; an own text box and an own rectangle on it. */
async function prepared(page: Page, file: string) {
  const doc = await PDFDocument.create(), sheetOf = doc.addPage([612, 700]), font = await doc.embedFont(StandardFonts.Helvetica);
  sheetOf.drawText('Page line one', { x: 100, y: 585, size: 16, font });
  sheetOf.drawText('Far below', { x: 100, y: 60, size: 16, font });
  sheetOf.drawImage(await doc.embedPng(Buffer.from(PNG, 'base64')), { x: 330, y: 300, width: 110, height: 80 });
  writeFileSync(file, await doc.save());
  await openPdfTools(page, 'edit');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  const still = async () => { await waitIdle(page, 30_000); await page.waitForTimeout(500); };
  await still();
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!, zoom = sheet.width / 612;
  const at = (x: number, y: number) => [sheet.x + x * zoom, sheet.y + y * zoom] as const;
  const drag = async (from: readonly [number, number], to: readonly [number, number]) => {
    await page.mouse.move(...from); await page.mouse.down();
    await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 5 });
    await page.mouse.move(...to, { steps: 5 }); await page.mouse.up();
  };
  await selectPdfTool(page, 'Text');
  await page.mouse.click(...at(100, 180));
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA');
  await page.keyboard.type('Own note');
  await page.mouse.click(...at(540, 640));
  await still();
  await selectPdfTool(page, 'Rect');
  await drag(at(100, 310), at(220, 400));
  await still();
  await selectPdfTool(page, 'Select');
  await page.mouse.click(...at(540, 640));
  await still();
  return { at, drag, still };
}

for (const { name, frame, gone, ...more } of CASES) test(`Delete after a frame around ${name}`, async ({ page }, info) => {
  const { at, drag, still } = await prepared(page, info.outputPath('page.pdf'));
  const before = await things(page);
  expect(before).toEqual({ line: 1, far: 1, picture: 1, box: 1, shape: 1 });
  await drag(at(frame[0], frame[1]), at(frame[2], frame[3]));
  await page.waitForTimeout(400);
  if ('move' in more) { await drag(at(130, 112), at(160, 130)); await still(); }
  await page.keyboard.press('Delete');
  const left = Object.fromEntries(Object.entries(before).map(([key, count]) => [key, (gone as readonly string[]).includes(key) ? 0 : count]));
  await expect.poll(() => things(page), { timeout: 15_000 }).toEqual(left);
  await still();
  expect(await things(page)).toEqual(left);
  await expect(page.locator('.toast-error:visible')).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect.poll(() => things(page), { timeout: 15_000 }).toEqual(before);
  await still();
  await page.keyboard.press('Control+y');
  await expect.poll(() => things(page), { timeout: 15_000 }).toEqual(left);
  await still();
  const text = (await extractPdfText((await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click())).bytes)).replace(/\s+/gu, '');
  expect(text).toContain('Farbelow');
  expect(text.includes('Pagelineone')).toBe(left.line === 1);
  expect(text.includes('Ownnote')).toBe(left.box === 1);
});

test('a line chosen with a frame, made bold, then deleted', async ({ page }, info) => {
  const { at, drag, still } = await prepared(page, info.outputPath('page.pdf'));
  await drag(at(80, 90), at(420, 135));
  await page.waitForTimeout(400);
  await page.locator('.oo-pdf-mini-toolbar').getByRole('button', { name: 'Bold', exact: true }).click();
  await still();
  await expect(page.locator('.toast-error:visible')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('bold.png') });
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await things(page)).far, { timeout: 15_000 }).toBe(1);
  await still();
  await expect(page.locator('.toast-error:visible')).toHaveCount(0);
  const text = (await extractPdfText((await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click())).bytes)).replace(/\s+/gu, '');
  expect(text).not.toContain('Pagelineone');
  expect(text).toContain('Farbelow');
});

test('a line chosen with a frame, copied and pasted: there twice, and the copy can be deleted', async ({ page, context }, info) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const { at, drag, still } = await prepared(page, info.outputPath('page.pdf'));
  const times = async () => (await extractPdfText((await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click())).bytes)).replace(/\s+/gu, '').split('Pagelineone').length - 1;
  await drag(at(80, 90), at(420, 135));
  await page.waitForTimeout(400);
  await page.keyboard.press('Control+c');
  await page.waitForTimeout(400);
  await page.keyboard.press('Control+v');
  await still();
  expect(await times()).toBe(2);
  await page.keyboard.press('Delete');
  await still();
  await expect(page.locator('.toast-error:visible')).toHaveCount(0);
  expect(await times()).toBe(1);
});
