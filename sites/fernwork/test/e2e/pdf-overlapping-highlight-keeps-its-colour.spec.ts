// A highlight whose lines overlap keeps its colour when the text of one line is changed: on the screen, in the saved file and in it opened
// again (interne Notiz overlapping-highlight-gets-stronger). PDFium filled each line on its own, so overlaps came out twice as strong.
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { decodePng } from '../support/text-edit-measure.mjs';
import { shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, openPdfTools, selectPdfTool, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1440, height: 900 } });
test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));

const PAGE = { width: 612, height: 700 };
const LINES: [string, number][] = [['First marked line', 600], ['Second marked line', 582], ['Third marked line', 564]];
// Right of the words, in the middle of the first line, where two lines overlap, in the middle of the second and the third.
const POINTS: [string, number, number][] = [['line 1', 330, 607], ['lines 1 and 2', 330, 596], ['line 2', 330, 587], ['lines 2 and 3', 330, 578], ['line 3', 330, 566]];
const quadsOf = () => LINES.map(([, y]) => ({ left: 70, right: 340, bottom: y - 7, top: y + 16 }));

/** `picture`: one that our own reader of foreign pictures gives up on, so the mark is drawn anew. */
async function marked(file: string, opacity: number) {
  const doc = await PDFDocument.create(), sheet = doc.addPage([PAGE.width, PAGE.height]), font = await doc.embedFont(StandardFonts.Helvetica);
  for (const [text, y] of LINES) sheet.drawText(text, { x: 72, y, size: 14, font });
  const quads = quadsOf(), rect = [70, quads[2].bottom, 340, quads[0].top];
  const picture = doc.context.register(doc.context.stream(
    `/Span BMC /R0 gs 0.33 1 0.74 rg ${quads.map(q => `${q.left} ${q.bottom} m ${q.right} ${q.bottom} l ${q.right} ${q.top} l ${q.left} ${q.top} l h`).join(' ')} f EMC`,
    { Type: 'XObject', Subtype: 'Form', BBox: rect, Resources: { ExtGState: { R0: { BM: 'Multiply', ca: opacity } } } }));
  sheet.node.set(PDFName.of('Annots'), doc.context.obj([doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Highlight', F: 4, Rect: rect,
    QuadPoints: quads.flatMap(q => [q.left, q.top, q.right, q.top, q.left, q.bottom, q.right, q.bottom]), C: [0.33, 1, 0.74], CA: opacity, AP: { N: picture } }))]));
  writeFileSync(file, await doc.save());
}

type Colours = Record<string, number[]>;
async function onScreen(page: Page): Promise<Colours> {
  await page.mouse.move(20, 600);
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!, zoom = sheet.width / PAGE.width;
  const data = (await page.screenshot({ caret: 'hide' })).toString('base64');
  return page.evaluate(async ({ data: png, at }) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    return Object.fromEntries(at.map(([name, x, y]) => [name, [...context.getImageData(Math.round(x), Math.round(y), 1, 1).data].slice(0, 3)]));
  }, { data, at: POINTS.map(([name, x, y]) => [name, sheet.x + x * zoom, sheet.y + (PAGE.height - y) * zoom] as [string, number, number]) });
}
/** The page as Poppler draws it, one pixel per point; grey is enough to see a mark twice as strong. */
function byPoppler(file: string): Colours {
  execFileSync('pdftoppm', ['-r', '72', '-f', '1', '-singlefile', '-png', file, file.replace(/\.pdf$/u, '')], { stdio: 'pipe' });
  const image = decodePng(readFileSync(file.replace(/\.pdf$/u, '.png'))) as { w: number; h: number; g: ArrayLike<number> };
  return Object.fromEntries(POINTS.map(([name, x, y]) => [name, [image.g[(image.h - Math.round(y)) * image.w + x]]]));
}
function expectSame(now: Colours, before: Colours, where: string) {
  for (const [name] of POINTS) now[name].forEach((value, channel) => expect(Math.abs(value - before[name][channel]), `${where}, ${name}: ${now[name]} instead of ${before[name]}`).toBeLessThanOrEqual(6));
}
async function open(page: Page, file: string) {
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await waitIdle(page, 30_000);
}
const save = async (page: Page, file: string) => { writeFileSync(file, (await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click())).bytes); return file; };
async function typeInto(page: Page, line: string, more: string) {
  await selectPdfTool(page, 'Select');
  await page.locator(`.oo-pdf-textbox[data-source-text="${line}"]`).first().dblclick();
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA');
  await page.keyboard.press('Control+End');
  await page.keyboard.type(more, { delay: 25 });
  await page.keyboard.press('Control+Enter');
  await waitIdle(page, 30_000);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(700);
}

for (const opacity of [1, 0.6]) test(`a mark of another program at ${opacity * 100} %: a word added to one line leaves the colour of all lines`, async ({ page }, info) => {
  const file = info.outputPath('marked.pdf');
  await marked(file, opacity);
  await openPdfTools(page, 'edit');
  await open(page, file);
  await page.waitForTimeout(700);
  const before = await onScreen(page), paper = byPoppler(file);
  expect(before['line 1'][0], 'the mark is seen').toBeLessThan(200);
  expectSame({ ...before, 'lines 1 and 2': before['line 1'] }, before, 'at first');
  await typeInto(page, 'First marked line', ' now');
  expectSame(await onScreen(page), before, 'after typing');
  const saved = await save(page, info.outputPath('saved.pdf'));
  expectSame(byPoppler(saved), paper, 'the saved file in Poppler');
  await page.keyboard.press('Control+z');
  await waitIdle(page, 30_000); await page.waitForTimeout(700);
  expectSame(await onScreen(page), before, 'after Undo');
  await page.keyboard.press('Control+y');
  await waitIdle(page, 30_000); await page.waitForTimeout(700);
  // Once more on what is ours now, in another line.
  await typeInto(page, 'Second marked line', ' too');
  expectSame(await onScreen(page), before, 'after a second line');
  const again = await save(page, info.outputPath('again.pdf'));
  await open(page, again);
  await expect(page.locator('.oo-pdf-doc-menu-button')).toContainText('again.pdf');
  await page.waitForTimeout(1_000);
  expectSame(await onScreen(page), before, 'opened again');
});

test('a mark of our own over close lines is as strong where they overlap', async ({ page }, info) => {
  const doc = await PDFDocument.create(), sheet = doc.addPage([PAGE.width, PAGE.height]), font = await doc.embedFont(StandardFonts.Helvetica);
  for (const [index, y] of [600, 590, 580].entries()) sheet.drawText(`Close line ${index + 1} of the text here`, { x: 72, y, size: 14, font });
  const file = info.outputPath('close.pdf');
  writeFileSync(file, await doc.save());
  await openPdfTools(page, 'document');
  await open(page, file);
  await expect(page.locator('.oo-pdf-reading-text')).toHaveCount(3, { timeout: 30_000 });
  await page.evaluate(() => { const lines = document.querySelectorAll('.oo-pdf-reading-text'), last = lines[2].firstChild!; window.getSelection()!.setBaseAndExtent(lines[0].firstChild!, 0, last, last.textContent!.length); });
  await page.locator('.oo-pdf-reading-layer').first().dispatchEvent('pointerup');
  await page.getByRole('toolbar', { name: 'Selected text' }).getByRole('button', { name: 'Highlight', exact: true }).click();
  await waitIdle(page, 30_000);
  const saved = await save(page, info.outputPath('own.pdf'));
  const out = await PDFDocument.load(readFileSync(saved)), mark = out.context.lookup((out.getPage(0).node.Annots() as any).get(0)) as any;
  const values: number[] = mark.lookup(PDFName.of('QuadPoints')).asArray().map((value: any) => value.asNumber());
  // The left edge of the marked lines, before the first letter begins: one colour from top to bottom.
  const x = Math.min(...values.filter((_, index) => index % 2 === 0)) + 0.3, ys = values.filter((_, index) => index % 2), from = Math.min(...ys) + 1.5, to = Math.max(...ys) - 1.5;
  execFileSync('pdftoppm', ['-r', '288', '-f', '1', '-singlefile', '-png', saved, saved.replace(/\.pdf$/u, '')]);
  const image = decodePng(readFileSync(saved.replace(/\.pdf$/u, '.png'))) as { w: number; h: number; g: ArrayLike<number> };
  const column = Array.from({ length: Math.floor((to - from) * 4) }, (_, index) => image.g[Math.round(image.h - (from + index / 4) * 4) * image.w + Math.floor(x * 4)]);
  writeFileSync(info.outputPath('column.json'), JSON.stringify({ values, column }));
  expect(Math.max(...column) - Math.min(...column), JSON.stringify(column)).toBeLessThanOrEqual(6);
});
