// A text box in a font of the library is copied, cut and pasted: on its page, on another one, into another document, with a shape, with
// letters another font writes. Found 2026-12-26, live: "PDF clipboard resource is unavailable", nothing was copied. The tests before
// copied lines of a PDF and text boxes in Helvetica only.
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { gotoEditor, openPdf, shippedDefaults, waitIdle } from './support/editor';
import { at, boxes, BOX, content, drag, H, listen, pickFont, saved, settle, type, W, writeBox } from './support/text-box';
import { selectPdfTool, switchDocument } from './util';

test.describe.configure({ mode: 'parallel', timeout: 120_000 });
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 900 },
  permissions: ['clipboard-read', 'clipboard-write'] });
test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));

async function plan(info: TestInfo, name: string, pages = 1) {
  const doc = await PDFDocument.create(), path = info.outputPath(`${name}.pdf`);
  for (let count = 0; count < pages; count++) doc.addPage([W, H]);
  writeFileSync(path, await doc.save());
  return path;
}
async function start(page: Page, info: TestInfo, pages = 1) {
  const fine = await listen(page);
  await gotoEditor(page);
  await openPdf(page, await plan(info, 'first', pages));
  return fine;
}
const copy = async (page: Page, key = 'c') => { await page.keyboard.press(`Control+${key}`); await page.waitForTimeout(800); await settle(page); };
const paste = async (page: Page) => { await page.keyboard.press('Control+v'); await settle(page); };
const texts = async (page: Page, pageIndex = 0) => (await content(page, pageIndex)).filter((item: any) => item.text).map((item: any) => `${item.text} ${item.fonts.join('+')}`).sort();
const times = (text: string, word: string) => text.split(word).length - 1;

test('copied and pasted on its page, saved and opened again', { tag: '@critical' }, async ({ page }, info) => {
  const fine = await start(page, info);
  await writeBox(page, 'Entwurf', 'Montserrat');
  await copy(page);
  await paste(page);
  await expect(boxes(page)).toHaveCount(2);
  await fine();
  expect(await texts(page)).toEqual(['Entwurf Montserrat', 'Entwurf Montserrat']);
  const pasted = await content(page);
  await page.keyboard.press('Control+z');
  expect(await texts(page)).toEqual(['Entwurf Montserrat']);
  await page.keyboard.press('Control+y');
  expect(await content(page)).toEqual(pasted);
  const file = await saved(page, info, 'copied');
  expect(times(file.text, 'Entwurf')).toBe(2);
  expect(file.fonts).toMatch(/Montserrat\S*\s.*\syes\s+yes/u);
  await openPdf(page, file.file);
  expect(await texts(page)).toEqual(['Entwurf Montserrat', 'Entwurf Montserrat']);
  await fine();
});

for (const key of ['c', 'x']) {
  test(`${key === 'x' ? 'cut' : 'copied'} and pasted on another page`, async ({ page }, info) => {
    const fine = await start(page, info, 2);
    await writeBox(page, 'Entwurf', 'Montserrat');
    await copy(page, key);
    await page.keyboard.press('Escape');
    const second = page.locator('.oo-pdf-sheet').nth(1);
    await second.scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    await page.mouse.click(...await at(page, 60, 60, 1));
    await paste(page);
    await fine();
    expect(await texts(page, 1)).toEqual(['Entwurf Montserrat']);
    expect(await texts(page, 0)).toEqual(key === 'x' ? [] : ['Entwurf Montserrat']);
    const file = await saved(page, info, 'pasted');
    expect(times(file.text, 'Entwurf')).toBe(key === 'x' ? 1 : 2);
    expect(file.fonts).toMatch(/Montserrat/u);
  });
}

// The page is blank after Ctrl+X: a new object on it was refused as "This transparent page cannot be safely edited".
test('cut and pasted on its page', async ({ page }, info) => {
  const fine = await start(page, info);
  await writeBox(page, 'Entwurf', 'Montserrat');
  await copy(page, 'x');
  expect(await texts(page)).toEqual([]);
  await paste(page);
  await fine();
  expect(await texts(page)).toEqual(['Entwurf Montserrat']);
  expect((await saved(page, info, 'cut')).fonts).toMatch(/Montserrat/u);
});

// Noto Sans is both: a font of the library and one the engine adds by itself.
for (const [script, letters, face, own = 'Montserrat'] of [['its own letters', '', /Montserrat/u], ['Noto Sans', '', /NotoSans/u, 'Noto Sans'],
  ['Arabic letters', 'مرحبا', /Naskh/u], ['Chinese letters', '你好', /NotoSansSC/u]] as [string, string, RegExp, string?][]) {
  test(`pasted into another document: ${script}, written on, saved and opened again`, async ({ page }, info) => {
    const fine = await start(page, info);
    const text = letters ? `Entwurf ${letters}` : 'Entwurf';
    await writeBox(page, text, own);
    await copy(page);
    if (letters) { await paste(page); await fine(); expect((await texts(page)).length, 'on its page').toBe(2); }
    await openPdf(page, await plan(info, 'second'));
    await waitIdle(page);
    await selectPdfTool(page, 'Select');
    await page.mouse.click(...await at(page, 60, 60));
    await paste(page);
    await fine();
    await expect(boxes(page)).toHaveCount(1);
    await page.screenshot({ path: info.outputPath('pasted.png') });
    const place = (await boxes(page).first().boundingBox())!, sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
    await page.keyboard.press('Escape');
    await type(page, ' neu', (place.x + 25 - sheet.x) / sheet.width * W, (place.y + place.height / 2 - sheet.y) / sheet.height * H);
    await fine();
    const file = await saved(page, info, 'in-the-other');
    expect(file.fonts.replace(/\s/gu, '')).toContain(own.replace(' ', ''));
    expect(file.fonts).toMatch(face);
    expect(file.text).toContain('Entwurf');
    expect(file.text).toContain('neu');
    if (letters) expect(file.text.normalize('NFKC')).toContain(letters);
    await openPdf(page, file.file);
    expect((await texts(page)).join()).toContain('Entwurf');
    await switchDocument(page, 'first.pdf');
    await waitIdle(page);
    expect((await texts(page)).length, 'the first document is as it was').toBe(letters ? 2 : 1);
    await fine();
  });
}

test('one word in a font of its own keeps it: written on, pasted into another document, saved', async ({ page }, info) => {
  const fine = await start(page, info);
  await writeBox(page, 'Entwurf eins', 'Montserrat');
  await page.mouse.dblclick(...await at(page, 175, BOX[1]), { delay: 25 });
  await expect(page.locator('textarea:focus, [contenteditable="true"]:focus')).toHaveCount(1);
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Control+Shift+ArrowLeft');
  await pickFont(page, 'Noto Sans');
  await settle(page);
  await page.keyboard.press('Escape');
  await settle(page);
  await type(page, ' neu', 175);
  await fine();
  const both = async (name: string) => {
    const file = await saved(page, info, name);
    expect(file.text).toContain('Entwurf eins neu');
    expect(file.fonts).toMatch(/Montserrat/u);
    expect(file.fonts).toMatch(/NotoSans/u);
    return file.file;
  };
  await both('written-on');
  await page.mouse.click(...await at(page, 175, BOX[1]));
  await copy(page);
  await openPdf(page, await plan(info, 'second'));
  await selectPdfTool(page, 'Select');
  await page.mouse.click(...await at(page, 60, 60));
  await paste(page);
  await fine();
  // The browser's own text stands in only until the page has drawn the copy.
  await expect(page.locator('.oo-pdf-sheet .oo-pdf-object.type-text .oo-pdf-object-content')).toHaveCount(0, { timeout: 4_000 });
  await page.screenshot({ path: info.outputPath('pasted.png') });
  await openPdf(page, await both('in-the-other'));
  expect(await texts(page)).toEqual(['Entwurf eins neu Montserrat+Noto Sans']);
  await fine();
});

test('a text box and a shape together', async ({ page }, info) => {
  const fine = await start(page, info);
  await writeBox(page, 'Entwurf', 'Montserrat');
  await selectPdfTool(page, 'Rect');
  await drag(page, await at(page, 80, 230), 80, 60);
  await settle(page);
  await selectPdfTool(page, 'Select');
  await page.keyboard.press('Escape');
  await page.mouse.click(...await at(page, 175, BOX[1]));
  await page.keyboard.down('Shift');
  await page.mouse.click(...await at(page, 80.5, 245));
  await page.keyboard.up('Shift');
  await copy(page);
  await paste(page);
  await fine();
  expect(await texts(page)).toEqual(['Entwurf Montserrat', 'Entwurf Montserrat']);
  const file = await saved(page, info, 'together');
  expect((await PDFDocument.load(readFileSync(file.file))).getPage(0).node.Annots()?.size(), 'both shapes').toBe(2);
  expect(times(file.text, 'Entwurf')).toBe(2);
});
