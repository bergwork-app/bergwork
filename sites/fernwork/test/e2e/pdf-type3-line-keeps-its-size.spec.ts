// A Type 3 font has a matrix of its own: letters of 9 pt were written at `58 Tf`. The bar said 58, and one letter the font lacks put the whole
// line in another font at 58 pt, off the page and into the saved file (click test, 2026-12-26).
import { expect, test } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName } from 'pdf-lib';
import { gotoEditor, openPdf, shippedDefaults } from './support/editor';
import { at, bar, H, listen, saved, settle, W } from './support/text-box';
import { selectPdfTool } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 900 } });
test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));

const LETTERS = 'Rhenus', SIZE = 58, SCALE = 0.155; // 58 Tf, painted as 9 pt
async function plan() {
  const doc = await PDFDocument.create(), { context } = doc, page = doc.addPage([W, H]);
  const codes = [...LETTERS].map(letter => letter.charCodeAt(0)), first = Math.min(...codes), last = Math.max(...codes);
  const procs = context.obj({}), widths: number[] = [], differences: any[] = [first];
  for (let code = first; code <= last; code += 1) {
    const letter = String.fromCharCode(code), there = LETTERS.includes(letter), high = /[Rh]/u.test(letter) ? 718 : 523;
    differences.push(PDFName.of(there ? letter : '.notdef'));
    widths.push(there ? 600 : 0);
    if (there) procs.set(PDFName.of(letter), context.register(context.stream(`600 0 40 0 560 ${high} d1 40 0 520 ${high} re f`)));
  }
  const font = context.register(context.obj({ Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 600, 750], FontMatrix: [SCALE / 1000, 0, 0, SCALE / 1000, 0, 0],
    CharProcs: procs, Encoding: { Type: 'Encoding', Differences: differences }, FirstChar: first, LastChar: last, Widths: widths, Resources: {} } as any));
  page.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: font } }));
  page.node.set(PDFName.of('Contents'), context.register(context.stream(`BT /F1 ${SIZE} Tf 1 0 0 1 60 ${H - 100} Tm (${LETTERS}) Tj ET`)));
  return doc.save({ useObjectStreams: false });
}
/** The ink of the saved page in points. */
function ink(file: string) {
  const pgm = spawnSync('pdftoppm', ['-r', '288', '-gray', file], { maxBuffer: 1 << 28 }).stdout, [head, width, height] = /^P5\s+(\d+)\s+(\d+)\s+255\s/u.exec(pgm.subarray(0, 40).toString('latin1'))!;
  const pixels = pgm.subarray(head.length), wide = Number(width), rows: number[] = [], columns: number[] = [];
  for (let index = 0; index < wide * Number(height); index += 1) if (pixels[index] < 128) { rows.push(Math.floor(index / wide)); columns.push(index % wide); }
  const span = (list: number[]) => [list.reduce((a, b) => Math.min(a, b)) / 4, list.reduce((a, b) => Math.max(a, b)) / 4];
  return { x: span(columns), y: span(rows) };
}

test('the bar says the size that is seen, and a letter the font lacks leaves the line as big as it was', async ({ page }, info) => {
  test.setTimeout(100_000);
  const fine = await listen(page), path = info.outputPath('plan.pdf');
  writeFileSync(path, await plan());
  const before = ink(path);
  await gotoEditor(page);
  await openPdf(page, path);
  await selectPdfTool(page, 'Select');
  await page.mouse.click(...await at(page, 70, 97));
  // Such a font does not say how big it is: the size is measured on its letters.
  await expect.poll(async () => Math.abs(Number(await bar(page).locator('input[aria-label="Size"], input[aria-label="Rich text size"]').first().inputValue()) - 9), 'about 9 pt, not 58').toBeLessThan(0.5);
  await page.mouse.dblclick(...await at(page, 70, 97), { delay: 25 });
  await expect(page.locator('textarea:focus')).toHaveCount(1);
  await page.keyboard.press('End');
  await page.keyboard.type(' ß', { delay: 60 });
  await page.waitForTimeout(1_200);
  await page.screenshot({ path: info.outputPath('typing.png') });
  await page.keyboard.press('Escape');
  await settle(page);
  await page.screenshot({ path: info.outputPath('after.png') });
  await fine();
  const { file } = await saved(page, info, 'after'), after = ink(file);
  expect(String(spawnSync('pdftotext', [file, '-']).stdout)).toContain('ß');
  expect(Math.abs(after.x[0] - before.x[0]), 'where it began').toBeLessThan(1);
  expect(after.x[1] - before.x[1], 'as wide as before and one letter').toBeGreaterThan(3);
  expect(after.x[1] - before.x[1]).toBeLessThan(14);
  expect(after.y[1] - after.y[0], 'as high as it was').toBeLessThan(11);
});
