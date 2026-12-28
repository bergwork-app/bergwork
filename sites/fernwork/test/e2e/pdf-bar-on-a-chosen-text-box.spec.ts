// The bar at a text box (found 2026-12-26): a font, a size or a colour chosen for one marked word changed the whole box, and Ctrl+B on a
// box or a line that is only selected did nothing.
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { gotoEditor, openPdf, shippedDefaults } from './support/editor';
import { at, bar, BOX, choose, content, H, listen, pickFont, saved, settle, W, writeBox } from './support/text-box';
import { selectPdfTool } from './util';

test.describe.configure({ mode: 'parallel', timeout: 100_000 });
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 900 } });
test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));

async function start(page: Page, info: TestInfo) {
  const fine = await listen(page), doc = await PDFDocument.create(), path = info.outputPath('plan.pdf');
  doc.addPage([W, H]).drawText('A line of the page', { x: 60, y: 60, size: 16, font: await doc.embedFont(StandardFonts.Helvetica) });
  writeFileSync(path, await doc.save());
  await gotoEditor(page);
  await openPdf(page, path);
  return fine;
}
/** The box with "eins" marked by a double click in the open editor. */
async function mark(page: Page) {
  await page.mouse.dblclick(...await at(page, 175, BOX[1]), { delay: 25 });
  await expect(page.locator('textarea:focus')).toHaveCount(1);
  await page.mouse.dblclick(...await at(page, 243, BOX[1]), { delay: 25 });
  await expect.poll(() => page.evaluate(() => { const field = document.activeElement as HTMLTextAreaElement; return field.value?.slice(field.selectionStart, field.selectionEnd).trim(); })).toBe('eins');
}
const looks = async (page: Page) => (await content(page)).find((item: any) => item.text === 'Entwurf eins')!;

const WORD: Record<string, { act: (page: Page) => Promise<void>; look: RegExp; fonts?: string[] }> = {
  font: { act: page => pickFont(page, 'Noto Sans'), look: /^400 normal 18,400 normal 18$/u, fonts: ['Montserrat', 'Noto Sans'] },
  size: { act: async page => { const field = bar(page).getByRole('textbox', { name: 'Rich text size', exact: true }); await field.click(); await field.fill('26'); await field.press('Enter'); }, look: /^400 normal 18,400 normal 26$/u },
  bold: { act: page => page.keyboard.press('Control+b'), look: /^400 normal 18,700 normal 18$/u },
};
for (const [name, { act, look, fonts = ['Montserrat'] }] of Object.entries(WORD)) {
  test(`${name} of one marked word is the word's alone, undone and done again`, async ({ page }, info) => {
    const fine = await start(page, info);
    await writeBox(page, 'Entwurf eins', 'Montserrat');
    const before = await content(page);
    await mark(page);
    await act(page);
    await settle(page);
    await page.waitForTimeout(1_500);
    await page.screenshot({ path: info.outputPath('word.png') });
    await fine();
    const after = await content(page);
    expect((await looks(page)).look).toMatch(look);
    expect((await looks(page)).fonts).toEqual(fonts);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z');
    expect(await content(page), 'undone').toEqual(before);
    await page.keyboard.press('Control+y');
    expect(await content(page), 'done again').toEqual(after);
    const file = await saved(page, info, name);
    for (const font of fonts) expect(file.fonts.replace(/\s/gu, '')).toContain(font.replace(' ', ''));
  });
}

const LEAVE: Record<string, (page: Page) => Promise<void>> = {
  'by Escape in the bar': async page => { await bar(page).getByRole('textbox', { name: 'Rich text size', exact: true }).click(); await page.keyboard.press('Escape'); },
  'by a click beside it': async page => { await page.mouse.click(...await at(page, 380, 380)); await choose(page); },
  'for another box': async page => { await page.mouse.click(...await at(page, 175, 312)); await page.waitForTimeout(500); await choose(page); },
};
for (const [how, leave] of Object.entries(LEAVE)) test(`the mark left ${how}, the bar is for the whole box`, async ({ page }, info) => {
  await start(page, info);
  await writeBox(page, 'Andere', '', 300);
  await writeBox(page, 'Entwurf eins', 'Montserrat');
  await mark(page);
  await leave(page);
  if (!await bar(page).isVisible()) await choose(page);
  await pickFont(page, 'Noto Sans');
  await settle(page);
  expect((await looks(page)).fonts).toEqual(['Noto Sans']);
});

test('Ctrl+B, I and U right after the click on a box and on a line of the page', async ({ page }, info) => {
  const fine = await start(page, info);
  await writeBox(page, 'Entwurf eins', 'Montserrat');
  await page.keyboard.press('Escape');
  await page.mouse.click(...await at(page, 380, 380));
  await page.waitForTimeout(700);
  await page.mouse.click(...await at(page, ...BOX));
  await page.keyboard.press('Control+b');
  await settle(page);
  expect((await looks(page)).look).toBe('700 normal 18');
  await page.keyboard.press('Control+i');
  await settle(page);
  expect((await looks(page)).look).toBe('700 italic 18');
  await selectPdfTool(page, 'Select');
  await page.mouse.click(...await at(page, 380, 380));
  await page.waitForTimeout(700);
  await page.mouse.click(...await at(page, 110, H - 65));
  await page.keyboard.press('Control+b');
  await settle(page);
  await page.waitForTimeout(1_500);
  await fine();
  const file = await saved(page, info, 'bold');
  expect(file.fonts).toMatch(/Montserrat-BoldItalic/u);
  expect(file.fonts).toMatch(/(Helvetica|Liberation\S*)-?Bold/u);
});

for (const key of ['F2', 'Enter']) test(`${key} right after the click opens the text, the caret at its end`, async ({ page }, info) => {
  const fine = await start(page, info);
  await writeBox(page, 'Entwurf eins', 'Montserrat');
  await page.keyboard.press('Escape');
  for (const [spot, typed] of [[BOX, ' zwei'], [[110, H - 65], ' and more']] as const) {
    await page.mouse.click(...await at(page, 380, 380));
    await page.waitForTimeout(700);
    await page.mouse.click(...await at(page, spot[0], spot[1]));
    await page.keyboard.press(key);
    await expect(page.locator('textarea:focus')).toHaveCount(1);
    await page.waitForTimeout(300);
    await page.keyboard.type(typed, { delay: 40 });
    await page.keyboard.press('Escape');
    await settle(page);
    await page.keyboard.press('Escape');
  }
  await fine();
  const texts = (await content(page)).map((item: any) => item.text);
  expect(texts).toContain('Entwurf eins zwei');
  expect(texts).toContain('A line of the page and more');
});

test('Ctrl+B is for the text it was pressed on, not for the one clicked next', async ({ page }, info) => {
  await start(page, info);
  await writeBox(page, 'Andere', 'Montserrat', 300);
  await writeBox(page, 'Entwurf eins', 'Montserrat');
  await page.keyboard.press('Escape');
  // The bar's button is off while the key comes, as during the change before it.
  await page.evaluate(() => {
    const off = () => document.querySelectorAll('.oo-pdf-mini-toolbar button[aria-label="Bold"]').forEach(node => node.setAttribute('aria-disabled', 'true'));
    (window as any).holdBold = window.setInterval(off, 5);
  });
  await page.mouse.click(...await at(page, ...BOX));
  await page.waitForTimeout(400);
  await page.keyboard.press('Control+b');
  await page.waitForTimeout(200);
  await page.mouse.click(...await at(page, 175, 312));
  await page.evaluate(() => { clearInterval((window as any).holdBold); document.querySelectorAll('.oo-pdf-mini-toolbar button[aria-label="Bold"]').forEach(node => node.removeAttribute('aria-disabled')); });
  await page.waitForTimeout(3_000);
  await settle(page);
  expect((await content(page)).map((item: any) => item.look).join(), 'nothing is bold').not.toContain('700');
});

