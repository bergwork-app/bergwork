// Enter in body text put the new line on the one below, both unreadable. The rest of the paragraph now goes down by one line, in the same
// step; where a table, a line, a field or the like stands in the way nothing moves and the user is told. Read from the saved file.
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { degrees, PDFDocument, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { gotoEditor, openPdf, shippedDefaults } from './support/editor';
import { listen, saved, settle } from './support/text-box';
import { selectPdfTool } from './util';

test.describe.configure({ mode: 'parallel', timeout: 120_000 });
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 900 } });
test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));

const FIRST = 'The first line of a paragraph', SECOND = 'goes on in a second line', THIRD = 'and ends in größeren Äpfeln.', FAR = 'Another one far below';
const SIZE = 14, PITCH = 18, TOP = 100, NEW = 'typed anew';
const PLACES: [string, number][] = [[FIRST, TOP], [SECOND, TOP + PITCH], [THIRD, TOP + 2 * PITCH], [FAR, TOP + 2 * PITCH + 90]];
async function dark(page: Page, clip: { x: number; y: number; width: number; height: number }) {
  const { rgba } = decodePng(await page.screenshot({ clip, scale: 'css' }));
  return Array.from({ length: rgba.length / 4 }, (_, index) => rgba[index * 4] + rgba[index * 4 + 1] + rgba[index * 4 + 2]).filter(value => value < 360).length;
}
const HINT = 'There is no room below for another line.';

/** A page of 420 × 400 as it is seen, with a paragraph from 60, 100 (its first baseline) and a line far below. */
async function open(page: Page, info: TestInfo, { turn = 0, extra }: { turn?: number; extra?: (sheet: PDFPage, font: PDFFont) => void } = {}) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), path = info.outputPath('plan.pdf');
  const sheet = doc.addPage(turn % 180 ? [400, 420] : [420, 400]);
  sheet.setRotation(degrees(turn));
  for (const [text, y] of PLACES) sheet.drawText(text, { ...(turn === 90 ? { x: y, y: 60 } : { x: 60, y: 400 - y }), size: SIZE, font, rotate: degrees(turn) });
  extra?.(sheet, font);
  writeFileSync(path, await doc.save());
  await gotoEditor(page);
  await openPdf(page, path);
  await selectPdfTool(page, 'Select');
  const place = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!, zoom = place.width / 420;
  return (x: number, y: number) => [place.x + x * zoom, place.y + y * zoom] as const;
}
/** Every line of the saved page with its top, as a reader finds it. */
function places(file: string) {
  const page = String(spawnSync('pdftotext', ['-bbox-layout', file, '-']).stdout);
  return new Map([...page.matchAll(/<line [^>]*yMin="([\d.]+)"[^>]*>([\s\S]*?)<\/line>/gu)].map(([, top, words]) =>
    [[...words.matchAll(/<word[^>]*>([^<]*)<\/word>/gu)].map(word => word[1]).join(' '), Number(top)]));
}
const start = new Map(PLACES), first = (found: Map<string, number>) => found.get(FIRST)!;
/** How far each line of the paragraph stands below the first one, more than it did. */
const down = (found: Map<string, number>, texts = [SECOND, THIRD, FAR]) => texts.map(text => Math.round((found.get(text)! - first(found) - start.get(text)! + TOP) * 10) / 10);
async function edit(page: Page, at: readonly [number, number], keys: () => Promise<void>) {
  await page.mouse.dblclick(...at, { delay: 25 });
  await expect(page.locator('textarea:focus')).toHaveCount(1);
  await page.keyboard.press('End');
  await keys();
  await page.keyboard.press('Escape');
  await settle(page);
  await page.keyboard.press('Escape');
}
const newLine = (page: Page) => async () => { await page.keyboard.press('Enter'); await page.keyboard.type(NEW, { delay: 40 }); };

for (const turn of [0, 90]) test(`the paragraph makes room${turn ? ' on a turned page' : ''}, one undo takes it all back`, async ({ page }, info) => {
  const fine = await listen(page), at = await open(page, info, { turn });
  // What is seen while typing is what stands there afterwards, the lines that made room included.
  const [left, top] = at(56, TOP + 6), [right, bottom] = at(300, TOP + 2 * PITCH + 40), clip = { x: left, y: top, width: right - left, height: bottom - top };
  let typing = 0;
  await edit(page, at(100, TOP - 5), async () => {
    await page.keyboard.press('Enter');
    await page.keyboard.type(NEW.slice(0, 5), { delay: 40 });
    // The page the engine reads from is given up after four seconds: the next key drew the new line behind the first one.
    await page.waitForTimeout(4_600);
    await page.keyboard.type(NEW.slice(5), { delay: 40 });
    await page.keyboard.press('Control+Home');
    await page.waitForTimeout(1_200);
    await page.screenshot({ path: info.outputPath('typing.png') });
    typing = await dark(page, clip);
  });
  await page.mouse.click(...at(380, 380));
  await page.waitForTimeout(1_000);
  await page.screenshot({ path: info.outputPath('after.png') });
  const rows = await dark(page, clip);
  expect(Math.abs(typing - rows) / rows, `dark pixels while typing ${typing}, afterwards ${rows}`).toBeLessThan(0.03);
  const after = places((await saved(page, info, 'after')).file), step = after.get(NEW)! - first(after);
  expect(step, 'the new line is a line below').toBeGreaterThan(SIZE);
  expect(step).toBeLessThan(SIZE * 1.6);
  const [second, third, far] = down(after);
  expect(Math.abs(second - step), 'the next line goes down by the new one').toBeLessThan(0.6);
  expect(third).toBe(second);
  expect(far).toBe(0);
  await page.keyboard.press('Control+z');
  await settle(page);
  const back = places((await saved(page, info, 'back')).file);
  expect(back.has(NEW)).toBe(false);
  expect(down(back)).toEqual([0, 0, 0]);
  await page.keyboard.press('Control+Shift+z');
  await settle(page);
  expect(down(places((await saved(page, info, 'again')).file))).toEqual([second, second, 0]);
  await expect(page.getByText(HINT)).toHaveCount(0);
  // The moved line is where the page shows it: a double click there writes in it.
  await edit(page, at(100, TOP + 2 * PITCH + step - 5), async () => { await page.keyboard.type(' Yes', { delay: 40 }); });
  await fine();
  const last = places((await saved(page, info, 'last')).file);
  expect([...last.keys()]).toEqual([FIRST, NEW, SECOND, `${THIRD} Yes`, FAR]);
});

test('a line edited before goes along, and a second new line moves them again', async ({ page }, info) => {
  const fine = await listen(page), at = await open(page, info);
  await edit(page, at(100, TOP + PITCH - 5), async () => { await page.keyboard.type(' too', { delay: 40 }); });
  await edit(page, at(100, TOP - 5), newLine(page));
  const once = places((await saved(page, info, 'once')).file), step = once.get(NEW)! - first(once);
  await page.screenshot({ path: info.outputPath('once.png') });
  expect(Math.abs(once.get(`${SECOND} too`)! - first(once) - PITCH - step)).toBeLessThan(0.6);
  expect(Math.abs(down(once, [THIRD])[0] - step)).toBeLessThan(0.6);
  await edit(page, at(80, TOP + step - 5), async () => { await page.keyboard.press('Control+End'); await page.keyboard.press('Enter'); await page.keyboard.type('and more', { delay: 40 }); });
  await page.screenshot({ path: info.outputPath('twice.png') });
  await fine();
  const twice = places((await saved(page, info, 'twice')).file);
  expect([...twice.keys()]).toEqual([FIRST, NEW, 'and more', `${SECOND} too`, THIRD, FAR]);
  expect(Math.abs(down(twice, [THIRD])[0] - 2 * step)).toBeLessThan(1.2);
  await expect(page.getByText(HINT)).toHaveCount(0);
});

test('Enter taken back before it is applied moves nothing', async ({ page }, info) => {
  const fine = await listen(page), at = await open(page, info);
  await edit(page, at(100, TOP - 5), async () => { await page.keyboard.press('Enter'); await page.waitForTimeout(600); await page.keyboard.press('Backspace'); await page.keyboard.type('!', { delay: 40 }); });
  await fine();
  const after = places((await saved(page, info, 'after')).file);
  expect([...after.keys()]).toEqual([`${FIRST}!`, SECOND, THIRD, FAR]);
  expect([SECOND, THIRD, FAR].map(text => Math.round((after.get(text)! - after.get(`${FIRST}!`)! - start.get(text)! + TOP) * 10) / 10)).toEqual([0, 0, 0]);
});

const IN_THE_WAY: Record<string, (sheet: PDFPage, font: PDFFont) => void> = {
  'a table': (sheet, font) => sheet.drawText('12.50', { x: 340, y: 400 - TOP - PITCH, size: SIZE, font }),
  'an underlined line': (sheet, font) => sheet.drawLine({ start: { x: 60, y: 400 - TOP - PITCH - 2 }, end: { x: 60 + font.widthOfTextAtSize(SECOND, SIZE), y: 400 - TOP - PITCH - 2 }, thickness: 0.8 }),
  'a drawn line': sheet => sheet.drawLine({ start: { x: 60, y: 400 - TOP - 2 * PITCH - 8 }, end: { x: 300, y: 400 - TOP - 2 * PITCH - 8 }, thickness: 1 }),
};
for (const [name, extra] of Object.entries(IN_THE_WAY)) test(`${name} in the way: the text is written, nothing moves, the user is told`, async ({ page }, info) => {
  const fine = await listen(page), at = await open(page, info, { extra });
  await edit(page, at(100, TOP - 5), newLine(page));
  await expect(page.getByText(HINT)).toBeVisible();
  await page.screenshot({ path: info.outputPath('told.png') });
  await fine();
  const { file, text } = await saved(page, info, 'after');
  // The lines lie on each other here, so a reader mixes them: every word is looked at by itself.
  for (const word of NEW.split(' ')) expect(text).toContain(word);
  const tops = new Map([...String(spawnSync('pdftotext', ['-bbox', file, '-']).stdout).matchAll(/yMin="([\d.]+)"[^>]*>([^<]*)<\/word>/gu)].map(([, top, word]) => [word, Number(top)]));
  for (const [word, y] of [['goes', PITCH], ['größeren', 2 * PITCH], ['Another', 2 * PITCH + 90]] as const) expect(Math.abs(tops.get(word)! - tops.get('paragraph')! - y), word).toBeLessThan(0.3);
});
