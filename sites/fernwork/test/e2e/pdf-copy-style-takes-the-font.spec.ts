// Copy style and Paste style (Ctrl+Alt+C, Ctrl+Alt+V) between text boxes take the font along. It said "Style copied" and the other box
// stayed in Helvetica (found 2026-12-26).
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { gotoEditor, openPdf, shippedDefaults, waitIdle } from './support/editor';
import { at, content, H, listen, plain, saved, settle, type, W, writeBox } from './support/text-box';
import { selectPdfTool } from './util';

test.describe.configure({ mode: 'parallel', timeout: 100_000 });
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 900 } });
test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));

async function blank(info: TestInfo, name: string) {
  const doc = await PDFDocument.create(), path = info.outputPath(`${name}.pdf`);
  doc.addPage([W, H]);
  writeFileSync(path, await doc.save());
  return path;
}
const OWN = [175, 150] as const, PLAIN = [175, 312] as const;
async function press(page: Page, key: 'c' | 'v', box: readonly [number, number]) {
  await page.keyboard.press('Escape');
  await page.mouse.click(...await at(page, ...box));
  await page.keyboard.press(`Control+Alt+${key}`);
  await page.waitForTimeout(500);
  await settle(page);
}
const fonts = async (page: Page) => Object.fromEntries((await content(page)).map((item: any) => [item.text, item.fonts.join()]));

test('from a font of the library to a standard one: Undo, Redo, written on, saved', async ({ page }, info) => {
  const fine = await listen(page);
  await gotoEditor(page);
  await openPdf(page, await blank(info, 'first'));
  await writeBox(page, 'Andere', '', 300);
  await writeBox(page, 'Entwurf', 'Montserrat');
  const before = await content(page);
  await press(page, 'c', OWN);
  await press(page, 'v', PLAIN);
  await fine();
  expect(await fonts(page)).toEqual({ Andere: 'Montserrat', Entwurf: 'Montserrat' });
  const after = await content(page);
  await page.screenshot({ path: info.outputPath('pasted.png') });
  await page.keyboard.press('Control+z');
  expect(plain(await content(page)), 'undone').toEqual(plain(before));
  await page.keyboard.press('Control+y');
  expect(plain(await content(page)), 'done again').toEqual(plain(after));
  await page.keyboard.press('Escape');
  await type(page, ' neu', ...PLAIN);
  await fine();
  expect(await fonts(page)).toEqual({ 'Andere neu': 'Montserrat', Entwurf: 'Montserrat' });
  const file = await saved(page, info, 'saved');
  expect(file.text).toContain('Andere neu');
  expect(file.fonts).toMatch(/Montserrat/u);
  expect(file.fonts).not.toMatch(/Helvetica\s.*\n.*Montserrat/u);
});

test('from a standard font to one of the library', async ({ page }, info) => {
  const fine = await listen(page);
  await gotoEditor(page);
  await openPdf(page, await blank(info, 'first'));
  await writeBox(page, 'Andere', '', 300);
  await writeBox(page, 'Entwurf', 'Montserrat');
  await press(page, 'c', PLAIN);
  await press(page, 'v', OWN);
  await fine();
  expect(JSON.stringify(await fonts(page))).not.toContain('Montserrat');
  expect((await saved(page, info, 'saved')).fonts).not.toMatch(/Montserrat/u);
});

test('into another document', async ({ page }, info) => {
  const fine = await listen(page);
  await gotoEditor(page);
  await openPdf(page, await blank(info, 'first'));
  await writeBox(page, 'Entwurf', 'Montserrat');
  await press(page, 'c', OWN);
  await openPdf(page, await blank(info, 'second'));
  await waitIdle(page);
  await writeBox(page, 'Andere', '', 300);
  await selectPdfTool(page, 'Select');
  await press(page, 'v', PLAIN);
  await fine();
  expect(await fonts(page)).toEqual({ Andere: 'Montserrat' });
  expect((await saved(page, info, 'saved')).fonts).toMatch(/Montserrat/u);
});
