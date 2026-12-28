// A text box with a bold word, typed in again (found 2026-12-26): the word looked plain and the old text showed grey under the new one until
// the box was left. What is seen while typing is what stands there afterwards, and the caret stands behind the drawn letters.
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { degrees, PDFDocument } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { gotoEditor, openPdf, shippedDefaults } from './support/editor';
import { at, BOX, content, H, listen, saved, settle, W, writeBox } from './support/text-box';

test.describe.configure({ mode: 'parallel', timeout: 120_000 });
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 900 } });
test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));

const field = (page: Page) => page.locator('.oo-pdf-object textarea:focus');
const drawn = (page: Page) => expect(field(page)).toHaveAttribute('data-text-edit-renderer', 'pdfium');
const caret = async (page: Page) => (await page.locator('[data-text-edit-renderer="pdfium-caret"] .oo-pdf-positioned-caret').boundingBox())!;
const open = async (page: Page) => { await page.mouse.dblclick(...await at(page, ...BOX), { delay: 25 }); await expect(field(page)).toHaveCount(1); };
/** "Meet in the yard", its first word bold, left. */
async function start(page: Page, info: TestInfo, font = '', turn = 0) {
  const fine = await listen(page), doc = await PDFDocument.create(), path = info.outputPath('plan.pdf');
  doc.addPage(turn % 180 ? [H, W] : [W, H]).setRotation(degrees(turn));
  writeFileSync(path, await doc.save());
  await gotoEditor(page);
  await openPdf(page, path);
  await writeBox(page, 'Meet in the yard', font);
  await open(page);
  await page.keyboard.press('Control+Home');
  for (let index = 0; index < 4; index += 1) await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Control+b');
  await settle(page);
  await page.keyboard.press('Escape');
  await settle(page);
  await expect.poll(async () => (await content(page))[0]?.look).toMatch(/^700 normal 18,400 normal 18$/u);
  return fine;
}
/** The dark pixels of a place column by column, and the grey ones. */
async function ink(page: Page, clip: { x: number; y: number; width: number; height: number }) {
  const { rgba, width } = decodePng(await page.screenshot({ clip, scale: 'css' })), columns = new Array(width).fill(0);
  let dark = 0, grey = 0;
  for (let index = 0; index < rgba.length / 4; index += 1) {
    const value = (rgba[index * 4] + rgba[index * 4 + 1] + rgba[index * 4 + 2]) / 3;
    if (value < 120) { dark += 1; columns[index % width] += 1; } else if (value < 235) grey += 1;
  }
  return { dark, grey, columns, right: clip.x + columns.reduce((last, count, index) => (count > 0 ? index : last), -1) };
}

for (const [font, turn] of [['', 0], ['Montserrat', 0], ['', 90], ['', 270]] as const) test(`the bold word is bold while the text goes on${font && ` in ${font}`}${turn ? ` on a page turned by ${turn}°` : ''}`, async ({ page }, info) => {
  const fine = await start(page, info, font, turn);
  await open(page);
  await drawn(page);
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' at noon', { delay: 60 });
  await page.waitForTimeout(1_200);
  await drawn(page);
  await page.screenshot({ path: info.outputPath('typing.png') });
  const box = (await field(page).boundingBox())!, clip = { x: Math.ceil(box.x) + 1, y: Math.ceil(box.y) + 1, width: Math.floor(box.width) - 2, height: Math.floor(box.height) - 2 };
  const bar = await caret(page), whole = await ink(page, clip);
  // The caret is a dark bar of its own right behind the last letter: the letters are compared without it.
  const letters = { ...clip, width: Math.floor(bar.x) - 1 - clip.x }, typing = await ink(page, letters);
  expect(bar.x - typing.right, 'the caret stands behind the last drawn letter').toBeLessThan(6);
  expect(whole.dark).toBeGreaterThan(200);
  await page.keyboard.press('Escape');
  await settle(page);
  await page.keyboard.press('Escape');
  await page.mouse.click(...await at(page, 60, 340));
  await page.waitForTimeout(1_500);
  await page.screenshot({ path: info.outputPath('left.png') });
  const left = await ink(page, letters);
  expect(Math.abs(typing.dark - left.dark) / left.dark, `dark pixels while typing ${typing.dark}, afterwards ${left.dark}`).toBeLessThan(0.03);
  expect(Math.abs(typing.grey - left.grey) / left.grey, `grey pixels while typing ${typing.grey}, afterwards ${left.grey}`).toBeLessThan(0.05);
  expect(typing.columns.filter((count, index) => Math.abs(count - left.columns[index]) > 2).length, 'letters at another place').toBeLessThan(4);
  await fine();
  const file = await saved(page, info, 'after');
  expect(file.text).toContain('Meet in the yard at noon');
  expect(file.fonts).toMatch(/Bold/u);
});

test('a click goes between the drawn letters, a double click takes the word', async ({ page }, info) => {
  const fine = await start(page, info);
  await open(page);
  await drawn(page);
  await page.keyboard.press('Control+Home');
  for (let index = 0; index < 12; index += 1) await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(400);
  const { x, y, height } = await caret(page);
  await page.keyboard.press('Control+End');
  await page.mouse.click(x + 1, y + height / 2);
  expect(await field(page).evaluate((area: HTMLTextAreaElement) => area.selectionStart), 'in front of "yard"').toBe(12);
  await page.waitForTimeout(700);
  await page.mouse.dblclick(x + 10, y + height / 2, { delay: 25 });
  expect(await field(page).evaluate((area: HTMLTextAreaElement) => area.value.slice(area.selectionStart, area.selectionEnd).trim())).toBe('yard');
  await page.screenshot({ path: info.outputPath('word.png') });
  await page.keyboard.type('hall', { delay: 40 });
  await page.keyboard.press('Escape');
  await settle(page);
  await fine();
  expect((await content(page))[0]).toMatchObject({ text: 'Meet in the hall', look: '700 normal 18,400 normal 18' });
});

test('all taken out and written anew, two lines, undone', async ({ page }, info) => {
  const fine = await start(page, info), before = await content(page);
  await open(page);
  await drawn(page);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await page.waitForTimeout(700);
  const box = (await field(page).boundingBox())!;
  await page.screenshot({ path: info.outputPath('empty.png') });
  // The caret may stand there, the old letters may not.
  expect((await ink(page, { x: box.x + 8, y: box.y + 2, width: Math.max(30, box.width - 12), height: box.height - 4 })).dark, 'the old text is gone').toBeLessThan(10);
  await page.keyboard.type('Come at six', { delay: 40 });
  await page.keyboard.press('Enter');
  await page.keyboard.type('to the hall', { delay: 40 });
  await page.waitForTimeout(900);
  await page.screenshot({ path: info.outputPath('two-lines.png') });
  await page.keyboard.press('Escape');
  await settle(page);
  await fine();
  expect((await saved(page, info, 'anew')).text).toContain('Come at six to the hall');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  expect(await content(page)).toEqual(before);
});

const value = (page: Page) => field(page).evaluate((area: HTMLTextAreaElement) => area.value);
const marked = (page: Page) => field(page).evaluate((area: HTMLTextAreaElement) => area.value.slice(area.selectionStart, area.selectionEnd));
/** Waits until the picture shows what is in the field. */
const shown = (page: Page) => expect.poll(async () => (await page.evaluate(() => (window as any).__fernworkTextEditPreviewLog.filter((entry: any) => entry.writtenText && entry.supported).at(-1)?.text)) === await value(page)).toBe(true);
const leave = async (page: Page) => { await page.keyboard.press('Escape'); await settle(page); return (await content(page))[0]; };

test('accents of a dead key and umlauts', async ({ page }, info) => {
  const fine = await start(page, info), cdp = await page.context().newCDPSession(page);
  await open(page);
  await drawn(page);
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' caf', { delay: 40 });
  await cdp.send('Input.imeSetComposition', { text: '´', selectionStart: 1, selectionEnd: 1 });
  await expect(page.locator('.oo-pdf-text-composition')).toHaveCount(1);
  await shown(page);
  await page.screenshot({ path: info.outputPath('dead-key.png') });
  await cdp.send('Input.insertText', { text: 'é' });
  await expect(page.locator('.oo-pdf-text-composition')).toHaveCount(0);
  await page.keyboard.type(' für Öl, Maß ñ', { delay: 40 });
  await shown(page);
  await drawn(page);
  await page.screenshot({ path: info.outputPath('accents.png') });
  expect(await leave(page)).toMatchObject({ text: 'Meet in the yard café für Öl, Maß ñ', look: '700 normal 18,400 normal 18' });
  await fine();
  expect((await saved(page, info, 'accents')).text).toContain('Meet in the yard café für Öl, Maß ñ');
});

test('marked with the mouse, taken back while typing', async ({ page }, info) => {
  const fine = await start(page, info);
  await open(page);
  await drawn(page);
  const places: { x: number; y: number; width: number; height: number }[] = [];
  for (const steps of [5, 6]) { // in front of "in", behind "the"
    if (steps === 5) await page.keyboard.press('Control+Home');
    for (let index = 0; index < steps; index += 1) await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(300);
    places.push(await caret(page));
  }
  const [from, to] = places, y = from.y + from.height / 2;
  await page.mouse.move(from.x + 1, y);
  await page.mouse.down();
  await page.mouse.move(to.x + 1, y, { steps: 8 });
  await page.mouse.up();
  expect(await marked(page)).toBe('in the');
  const mark = (await page.locator('.oo-pdf-positioned-selection').boundingBox())!;
  expect(Math.abs(mark.x - from.x), 'the mark begins at the drawn letter').toBeLessThan(3);
  expect(Math.abs(mark.x + mark.width - to.x), 'and ends there').toBeLessThan(3);
  await page.screenshot({ path: info.outputPath('marked.png') });
  await page.keyboard.type('behind our', { delay: 40 });
  expect(await value(page)).toBe('Meet behind our yard');
  for (let index = 0; index < 20 && await value(page) !== 'Meet in the yard'; index += 1) await page.keyboard.press('Control+z');
  expect(await value(page)).toBe('Meet in the yard');
  await shown(page);
  await drawn(page);
  await page.screenshot({ path: info.outputPath('taken-back.png') });
  await page.keyboard.press('Control+End');
  await page.keyboard.type('!', { delay: 40 });
  await shown(page);
  expect(await leave(page)).toMatchObject({ text: 'Meet in the yard!', look: '700 normal 18,400 normal 18' });
  await fine();
});

test('zoomed while the field is open', async ({ page }, info) => {
  const fine = await start(page, info);
  await open(page);
  await drawn(page);
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' at', { delay: 40 });
  await shown(page);
  const before = (await field(page).boundingBox())!;
  await page.mouse.move(...await at(page, ...BOX));
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -240);
  await page.keyboard.up('Control');
  await expect.poll(async () => (await field(page).boundingBox())!.height).toBeGreaterThan(before.height * 1.1);
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' noon', { delay: 60 });
  await page.waitForTimeout(2_000);
  await drawn(page);
  await page.screenshot({ path: info.outputPath('zoomed.png') });
  const box = (await field(page).boundingBox())!, bar = await caret(page), clip = { x: Math.ceil(box.x) + 1, y: Math.ceil(box.y) + 1, width: Math.floor(bar.x - box.x) - 3, height: Math.floor(box.height) - 2 };
  const typing = await ink(page, clip);
  expect(bar.x - typing.right, 'the caret stands behind the last drawn letter').toBeLessThan(10);
  expect(await leave(page)).toMatchObject({ text: 'Meet in the yard at noon', look: '700 normal 18,400 normal 18' });
  await page.keyboard.press('Escape');
  await page.mouse.click(...await at(page, 60, 340));
  await page.waitForTimeout(1_500);
  const left = await ink(page, clip);
  expect(Math.abs(typing.dark - left.dark) / left.dark, `dark pixels while typing ${typing.dark}, afterwards ${left.dark}`).toBeLessThan(0.03);
  await fine();
});
